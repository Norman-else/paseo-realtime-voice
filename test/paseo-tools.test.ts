import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { executePaseoTool, REALTIME_TOOL_DEFINITIONS } from "../server/paseo-tools";
import type { PaseoLike } from "../server/paseo-types";

function makeFakePaseo(overrides: Partial<any> = {}): PaseoLike {
  const sentCalls: Array<{ id: string; text: string; options?: any }> = [];
  const agents = new Map<string, any>([
    [
      "ag_1",
      {
        id: "ag_1",
        title: "Auth Fix",
        status: "idle",
        provider: "claude",
        model: "claude-sonnet",
        workspaceId: "ws_1",
        cwd: "/work/app",
        pendingPermissions: [],
      },
    ],
    [
      "ag_2",
      {
        id: "ag_2",
        title: "Deploy Script",
        status: "running",
        provider: "codex",
        model: "gpt-5.4",
        workspaceId: "ws_2",
        cwd: "/work/ops",
        pendingPermissions: [
          {
            id: "perm_1",
            name: "bash",
            title: "Run terraform apply",
            description: "Apply production plan",
          },
        ],
      },
    ],
  ]);

  const workspaces = [
    { id: "ws_1", name: "app", title: "App Repo", workspaceDirectory: "/work/app", branch: "main" },
    { id: "ws_2", name: "ops", title: "Ops Repo", workspaceDirectory: "/work/ops", branch: "deploy" },
  ];

  const base = {
    sentCalls,
    workspaces: {
      list: async () => ({ entries: workspaces }),
      ref: (id: string) => ({
        refresh: async () => workspaces.find((w) => w.id === id) ?? null,
      }),
    },
    providers: {
      listAvailable: async () => ({
        providers: [
          { provider: "mistral", available: false },
          { provider: "claude", available: true },
        ],
      }),
    },
    agents: {
      list: async () => ({
        entries: Array.from(agents.values()).map((agent) => ({ agent })),
      }),
      create: async (opts: any) => {
        const created = {
          id: "ag_new",
          title: opts.title ?? "New Agent",
          status: "running",
          provider: opts.config.provider,
          workspaceId: "ws_1",
          cwd: opts.cwd,
          pendingPermissions: [],
        };
        agents.set(created.id, created);
        return {
          id: created.id,
          title: created.title,
          cwd: created.cwd,
          workspaceId: created.workspaceId,
          refresh: async () => ({ agent: created }),
        };
      },
      ref: (id: string) => ({
        id,
        refresh: async () => {
          const found = agents.get(id);
          return found ? { agent: found } : null;
        },
        send: async (text: string, options?: any) => {
          sentCalls.push({ id, text, options });
          if (overrides.rejectActiveTurnBehavior && options?.activeTurnBehavior) {
            throw new Error("Unsupported field activeTurnBehavior");
          }
        },
        timeline: {
          refetch: async () => ({
            entries: [
              { item: { type: "user_message", text: "Check tests" }, timestamp: "2026-12-31T00:00:00Z" },
              {
                item: { type: "assistant_message", text: overrides.longReply ?? "All 12 tests passed." },
                timestamp: "2026-12-31T00:00:10Z",
              },
            ],
          }),
        },
      }),
    },
    ...overrides,
  };
  return base as unknown as PaseoLike;
}

describe("executePaseoTool", () => {
  test("exports all 9 Realtime orchestration tool definitions", () => {
    const names = REALTIME_TOOL_DEFINITIONS.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "create_agent",
      "end_voice_session",
      "get_focused_agent_context",
      "inspect_agent",
      "list_agents",
      "list_pending_permissions",
      "list_workspaces",
      "send_agent_prompt",
      "set_focus_agent",
    ]);
  });

  test("end_voice_session signals client to close the voice session cleanly", async () => {
    const res = await executePaseoTool(makeFakePaseo(), {
      name: "end_voice_session",
      argumentsJson: JSON.stringify({ reason: "user asked to exit" }),
    });
    assert.equal(res.endVoiceSession, true);
    assert.equal(JSON.parse(res.outputJson).ok, true);
  });

  test("get_focused_agent_context returns structured error when no agent focused", async () => {
    const res = await executePaseoTool(makeFakePaseo(), {
      name: "get_focused_agent_context",
      argumentsJson: "{}",
    });
    const parsed = JSON.parse(res.outputJson);
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /no focused agent/i);
  });

  test("get_focused_agent_context returns focused agent metadata and recent turns", async () => {
    const res = await executePaseoTool(makeFakePaseo(), {
      name: "get_focused_agent_context",
      argumentsJson: JSON.stringify({ messageLimit: 4 }),
      focusedAgentId: "ag_1",
    });
    const parsed = JSON.parse(res.outputJson);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.agent.title, "Auth Fix");
    assert.equal(parsed.messages.length, 2);
    assert.match(parsed.messages[1].text, /12 tests passed/);
  });

  test("send_agent_prompt defaults to focusedAgentId and queue behavior, returning trackedAgentId", async () => {
    const fake: any = makeFakePaseo();
    const res = await executePaseoTool(fake, {
      name: "send_agent_prompt",
      argumentsJson: JSON.stringify({ prompt: "Add unit test" }),
      focusedAgentId: "ag_1",
    });
    const parsed = JSON.parse(res.outputJson);
    assert.equal(parsed.ok, true);
    assert.equal(res.trackedAgentId, "ag_1");
    assert.equal(fake.sentCalls.length, 1);
    assert.deepEqual(fake.sentCalls[0], {
      id: "ag_1",
      text: "Add unit test",
      options: { activeTurnBehavior: "queue" },
    });
  });

  test("send_agent_prompt retries cleanly when older daemon rejects activeTurnBehavior", async () => {
    const fake: any = makeFakePaseo({ rejectActiveTurnBehavior: true });
    const res = await executePaseoTool(fake, {
      name: "send_agent_prompt",
      argumentsJson: JSON.stringify({ prompt: "Retry me" }),
      focusedAgentId: "ag_1",
    });
    const parsed = JSON.parse(res.outputJson);
    assert.equal(parsed.ok, true);
    assert.equal(fake.sentCalls.length, 2);
    assert.equal(fake.sentCalls[1].options, undefined);
  });

  test("create_agent resolves cwd from workspaceId and falls back to available provider", async () => {
    const res = await executePaseoTool(makeFakePaseo(), {
      name: "create_agent",
      argumentsJson: JSON.stringify({
        workspaceId: "ws_1",
        title: "Write Docs",
        prompt: "Update README",
      }),
    });
    const parsed = JSON.parse(res.outputJson);
    assert.equal(parsed.ok, true);
    assert.equal(res.newFocusedAgentId, "ag_new");
    assert.equal(res.newFocusedAgentTitle, "Write Docs");
    assert.equal(res.trackedAgentId, "ag_new");
    assert.equal(parsed.agent.provider, "claude");
  });

  test("set_focus_agent validates target agent and returns new focus identity", async () => {
    const res = await executePaseoTool(makeFakePaseo(), {
      name: "set_focus_agent",
      argumentsJson: JSON.stringify({ agentId: "ag_2" }),
    });
    const parsed = JSON.parse(res.outputJson);
    assert.equal(parsed.ok, true);
    assert.equal(res.newFocusedAgentId, "ag_2");
    assert.equal(res.newFocusedAgentTitle, "Deploy Script");
  });

  test("list_pending_permissions reports waiting permissions clearly", async () => {
    const res = await executePaseoTool(makeFakePaseo(), {
      name: "list_pending_permissions",
      argumentsJson: "{}",
    });
    const parsed = JSON.parse(res.outputJson);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0].agentId, "ag_2");
  });

  test("caps serialized output to <= 6000 chars and handles malformed JSON / unknown tools", async () => {
    const bigRes = await executePaseoTool(makeFakePaseo({ longReply: "X".repeat(12000) }), {
      name: "inspect_agent",
      argumentsJson: JSON.stringify({ agentId: "ag_1" }),
    });
    assert.ok(bigRes.outputJson.length <= 6000, `output too large: ${bigRes.outputJson.length}`);

    const badJson = await executePaseoTool(makeFakePaseo(), {
      name: "list_agents",
      argumentsJson: "{bad-json",
    });
    assert.equal(JSON.parse(badJson.outputJson).ok, false);

    const unknown = await executePaseoTool(makeFakePaseo(), {
      name: "does_not_exist",
      argumentsJson: "{}",
    });
    assert.equal(JSON.parse(unknown.outputJson).ok, false);
  });

  test("serializeBounded stays <= 6000 chars even when raw payload contains heavy JSON quotes", async () => {
    const manyAgents = Array.from({ length: 50 }, (_, i) => ({
      agent: {
        id: `ag_${i}`,
        title: `Agent "${i}" with "quotes" and path \\server\\share\\${"x".repeat(120)}`,
        status: "running",
        provider: "claude",
        model: "claude-sonnet",
        workspaceId: `ws_${i}`,
        cwd: `/very/long/path/${"segment/".repeat(20)}`,
        pendingPermissions: [],
      },
    }));
    const fake = makeFakePaseo({
      agents: {
        list: async () => ({ entries: manyAgents }),
      },
    });
    const res = await executePaseoTool(fake, {
      name: "list_agents",
      argumentsJson: JSON.stringify({ limit: 50 }),
    });
    assert.ok(
      res.outputJson.length <= 6000,
      `serialized output exceeded 6000 chars: ${res.outputJson.length}`,
    );
    const parsed = JSON.parse(res.outputJson);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.truncated, true);
  });
});
