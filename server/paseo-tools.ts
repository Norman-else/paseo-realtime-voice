import { extractTimelineMessages } from "./session-config";
import type { PaseoLike, RealtimeToolDefinition } from "./paseo-types";

const MAX_TOOL_OUTPUT_CHARS = 6000;

export const REALTIME_TOOL_DEFINITIONS: RealtimeToolDefinition[] = [
  {
    type: "function",
    name: "get_focused_agent_context",
    description:
      "Read the currently focused Paseo agent's status, workspace, pending permissions, and recent conversation messages.",
    parameters: {
      type: "object",
      properties: {
        messageLimit: {
          type: "integer",
          minimum: 1,
          maximum: 15,
          description: "How many recent messages to return (default 6).",
        },
      },
    },
  },
  {
    type: "function",
    name: "list_workspaces",
    description: "List active workspaces on the connected Paseo host.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional substring filter on name, title, or path." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max workspaces (default 20)." },
      },
    },
  },
  {
    type: "function",
    name: "list_agents",
    description: "List agents on the Paseo host, optionally filtered by workspace, status, or search text.",
    parameters: {
      type: "object",
      properties: {
        workspaceId: { type: "string" },
        query: { type: "string" },
        statuses: {
          type: "array",
          items: { type: "string", enum: ["initializing", "idle", "running", "error", "closed"] },
        },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
    },
  },
  {
    type: "function",
    name: "inspect_agent",
    description: "Inspect any Paseo agent by ID, including status, pending permissions, and recent turns.",
    parameters: {
      type: "object",
      required: ["agentId"],
      properties: {
        agentId: { type: "string" },
        messageLimit: { type: "integer", minimum: 1, maximum: 15 },
      },
    },
  },
  {
    type: "function",
    name: "send_agent_prompt",
    description:
      "Send a prompt to the focused agent (or a specified agentId). Defaults to behavior='queue' to avoid accidentally interrupting a running turn.",
    parameters: {
      type: "object",
      required: ["prompt"],
      properties: {
        agentId: { type: "string", description: "Optional target agent ID; defaults to focused agent." },
        prompt: { type: "string", description: "The instruction to send to the coding agent." },
        behavior: {
          type: "string",
          enum: ["queue", "steer", "interrupt"],
          description: "How to handle an active turn (default 'queue').",
        },
      },
    },
  },
  {
    type: "function",
    name: "create_agent",
    description: "Create and start a new coding agent in a workspace or directory.",
    parameters: {
      type: "object",
      required: ["title", "prompt"],
      properties: {
        workspaceId: { type: "string", description: "Workspace ID to derive cwd from." },
        cwd: { type: "string", description: "Working directory path (optional if workspaceId is given)." },
        title: { type: "string", description: "Short descriptive title for the new agent." },
        provider: {
          type: "string",
          description: "Optional provider or provider/model (defaults to first available provider on host).",
        },
        prompt: { type: "string", description: "Initial task prompt for the new agent." },
        focus: { type: "boolean", description: "Whether to switch voice focus to this agent (default true)." },
      },
    },
  },
  {
    type: "function",
    name: "set_focus_agent",
    description: "Switch the voice session's focused agent to another agent on this host.",
    parameters: {
      type: "object",
      required: ["agentId"],
      properties: {
        agentId: { type: "string" },
      },
    },
  },
  {
    type: "function",
    name: "list_pending_permissions",
    description: "List all agents currently waiting for human permission approval in Paseo UI.",
    parameters: {
      type: "object",
      properties: {},
    },
  },
  {
    type: "function",
    name: "end_voice_session",
    description:
      "Immediately exit and close the current Realtime Voice mode session when the user asks to exit voice mode, close the voice interface, hang up, or stop listening (e.g. '退出语音模式', '关闭语音', '挂断', '停止语音', 'exit voice mode').",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Optional brief reason." },
      },
    },
  },
];

export interface ExecutePaseoToolResult {
  outputJson: string;
  newFocusedAgentId?: string;
  newFocusedAgentTitle?: string;
  trackedAgentId?: string;
  endVoiceSession?: boolean;
}

function serializeBounded(payload: unknown): string {
  const raw = JSON.stringify(payload);
  if (raw.length <= MAX_TOOL_OUTPUT_CHARS) return raw;
  let maxPreview = MAX_TOOL_OUTPUT_CHARS - 80;
  while (maxPreview > 0) {
    const candidate = JSON.stringify({
      ok: true,
      truncated: true,
      preview: raw.slice(0, maxPreview),
    });
    if (candidate.length <= MAX_TOOL_OUTPUT_CHARS) {
      return candidate;
    }
    const overflow = candidate.length - MAX_TOOL_OUTPUT_CHARS;
    maxPreview -= Math.max(64, overflow);
  }
  return JSON.stringify({ ok: true, truncated: true, preview: "" });
}

function errorOutput(message: string): ExecutePaseoToolResult {
  return { outputJson: JSON.stringify({ ok: false, error: message }) };
}

function summarizePermissions(permissions: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(permissions)) return [];
  return permissions.slice(0, 10).map((item) => {
    const p = item as Record<string, unknown>;
    return {
      id: p.id ?? null,
      name: p.name ?? p.toolName ?? "unknown",
      title: p.title ?? null,
      description:
        typeof p.description === "string" ? p.description.slice(0, 240) : null,
    };
  });
}

async function inspectOneAgent(
  paseo: PaseoLike,
  agentId: string,
  messageLimit: number,
) {
  const handle = paseo.agents.ref(agentId);
  const [refreshed, timeline] = await Promise.all([
    handle.refresh().catch(() => null),
    handle.timeline.refetch({ limit: Math.min(30, messageLimit * 3) }).catch(() => null),
  ]);
  const agent = refreshed?.agent ?? timeline?.agent ?? null;
  if (!agent) return null;

  const perMessageMaxChars = Math.max(240, Math.floor(3800 / Math.max(1, messageLimit)));
  const messages = extractTimelineMessages(
    timeline?.entries ?? [],
    messageLimit,
    perMessageMaxChars,
  );

  return {
    agent: {
      id: agent.id,
      title: agent.title ?? agent.id,
      status: agent.status,
      provider: agent.provider,
      model: agent.model ?? null,
      workspaceId: agent.workspaceId ?? null,
      cwd: agent.cwd,
      pendingPermissions: summarizePermissions(agent.pendingPermissions),
    },
    messages,
  };
}

export async function executePaseoTool(
  paseo: PaseoLike,
  input: {
    name: string;
    argumentsJson: string;
    focusedAgentId?: string;
  },
): Promise<ExecutePaseoToolResult> {
  let args: Record<string, unknown> = {};
  if (input.argumentsJson && input.argumentsJson.trim().length > 0) {
    try {
      const parsed = JSON.parse(input.argumentsJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      } else {
        return errorOutput("Tool arguments must be a JSON object.");
      }
    } catch {
      return errorOutput("Invalid JSON in tool arguments.");
    }
  }

  try {
    switch (input.name) {
      case "get_focused_agent_context": {
        if (!input.focusedAgentId) {
          return errorOutput(
            "No focused agent is selected. Use list_agents to discover agents or set_focus_agent to pick one.",
          );
        }
        const limit =
          typeof args.messageLimit === "number"
            ? Math.min(15, Math.max(1, Math.floor(args.messageLimit)))
            : 6;
        const details = await inspectOneAgent(paseo, input.focusedAgentId, limit);
        if (!details) {
          return errorOutput(`Focused agent ${input.focusedAgentId} was not found.`);
        }
        return { outputJson: serializeBounded({ ok: true, ...details }) };
      }

      case "list_workspaces": {
        const limit =
          typeof args.limit === "number"
            ? Math.min(50, Math.max(1, Math.floor(args.limit)))
            : 20;
        const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        const result = await paseo.workspaces.list({ page: { limit: Math.max(limit, 30) } } as never);
        const filtered = (result.entries ?? [])
          .filter((ws: any) => {
            if (!query) return true;
            const hay = `${ws.title ?? ""} ${ws.name ?? ""} ${ws.workspaceDirectory ?? ws.directory ?? ""} ${ws.branch ?? ""}`.toLowerCase();
            return hay.includes(query);
          })
          .slice(0, limit)
          .map((ws: any) => ({
            id: ws.id,
            title: ws.title ?? ws.name ?? ws.id,
            cwd: ws.workspaceDirectory ?? ws.directory ?? ws.projectRootPath ?? null,
            branch: ws.branch ?? null,
            status: ws.status ?? null,
          }));
        return { outputJson: serializeBounded({ ok: true, workspaces: filtered }) };
      }

      case "list_agents": {
        const limit =
          typeof args.limit === "number"
            ? Math.min(50, Math.max(1, Math.floor(args.limit)))
            : 25;
        const workspaceId = typeof args.workspaceId === "string" ? args.workspaceId.trim() : "";
        const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        const statuses = Array.isArray(args.statuses)
          ? new Set(args.statuses.filter((s): s is string => typeof s === "string"))
          : null;

        const result = await paseo.agents.list({ page: { limit: Math.max(limit, 50) } } as never);
        const agents = (result.entries ?? [])
          .map((e) => e.agent)
          .filter(Boolean)
          .filter((a: any) => {
            if (workspaceId && a.workspaceId !== workspaceId) return false;
            if (statuses && statuses.size > 0 && !statuses.has(a.status)) return false;
            if (query) {
              const hay = `${a.title ?? ""} ${a.id} ${a.cwd ?? ""} ${a.provider ?? ""}`.toLowerCase();
              if (!hay.includes(query)) return false;
            }
            return true;
          })
          .slice(0, limit)
          .map((a: any) => ({
            id: a.id,
            title: a.title ?? a.id,
            status: a.status,
            provider: a.provider,
            model: a.model ?? null,
            workspaceId: a.workspaceId ?? null,
            cwd: a.cwd,
            hasPendingPermission: Array.isArray(a.pendingPermissions) && a.pendingPermissions.length > 0,
            isFocused: a.id === input.focusedAgentId,
          }));
        return { outputJson: serializeBounded({ ok: true, agents }) };
      }

      case "inspect_agent": {
        const agentId = typeof args.agentId === "string" ? args.agentId.trim() : "";
        if (!agentId) return errorOutput("agentId is required.");
        const limit =
          typeof args.messageLimit === "number"
            ? Math.min(15, Math.max(1, Math.floor(args.messageLimit)))
            : 6;
        const details = await inspectOneAgent(paseo, agentId, limit);
        if (!details) return errorOutput(`Agent ${agentId} was not found.`);
        return { outputJson: serializeBounded({ ok: true, ...details }) };
      }

      case "send_agent_prompt": {
        const targetId =
          typeof args.agentId === "string" && args.agentId.trim().length > 0
            ? args.agentId.trim()
            : input.focusedAgentId;
        if (!targetId) {
          return errorOutput("No agentId provided and no focused agent is active.");
        }
        const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!prompt) return errorOutput("prompt cannot be empty.");

        const behavior =
          args.behavior === "steer" || args.behavior === "interrupt" || args.behavior === "queue"
            ? args.behavior
            : "queue";

        const handle = paseo.agents.ref(targetId);
        try {
          await handle.send(prompt, { activeTurnBehavior: behavior });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/activeTurnBehavior|unsupported|unknown/i.test(msg)) {
            await handle.send(prompt);
          } else {
            throw err;
          }
        }

        return {
          outputJson: serializeBounded({
            ok: true,
            agentId: targetId,
            behavior,
            status: "sent",
          }),
          trackedAgentId: targetId,
        };
      }

      case "create_agent": {
        const title = typeof args.title === "string" ? args.title.trim() : "";
        const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!title || !prompt) {
          return errorOutput("Both title and prompt are required to create an agent.");
        }

        let cwd = typeof args.cwd === "string" ? args.cwd.trim() : "";
        const workspaceId = typeof args.workspaceId === "string" ? args.workspaceId.trim() : "";
        if (!cwd && workspaceId) {
          const ws = (await paseo.workspaces.ref(workspaceId).refresh().catch(() => null)) as any;
          cwd = ws?.workspaceDirectory ?? ws?.directory ?? ws?.projectRootPath ?? "";
        }
        if (!cwd && input.focusedAgentId) {
          const focused = await paseo.agents.ref(input.focusedAgentId).refresh().catch(() => null);
          cwd = focused?.agent?.cwd ?? "";
        }
        if (!cwd) {
          return errorOutput("Please provide cwd or workspaceId to create an agent.");
        }

        let provider = typeof args.provider === "string" ? args.provider.trim() : "";
        if (!provider) {
          const avail = await paseo.providers.listAvailable();
          const first = (avail.providers ?? []).find((p) => p.available);
          if (!first) {
            return errorOutput("No available agent providers found on this Paseo host.");
          }
          provider = first.provider;
        }

        const created = await paseo.agents.create({
          config: { provider },
          cwd,
          title,
          prompt,
        });

        const shouldFocus = args.focus !== false;
        return {
          outputJson: serializeBounded({
            ok: true,
            agent: {
              id: created.id,
              title: created.title ?? title,
              provider,
              cwd,
              workspaceId: created.workspaceId ?? (workspaceId || null),
            },
          }),
          trackedAgentId: created.id,
          ...(shouldFocus
            ? {
                newFocusedAgentId: created.id,
                newFocusedAgentTitle: created.title ?? title,
              }
            : {}),
        };
      }

      case "set_focus_agent": {
        const agentId = typeof args.agentId === "string" ? args.agentId.trim() : "";
        if (!agentId) return errorOutput("agentId is required.");
        const details = await inspectOneAgent(paseo, agentId, 4);
        if (!details) return errorOutput(`Agent ${agentId} was not found.`);
        return {
          outputJson: serializeBounded({ ok: true, ...details }),
          newFocusedAgentId: details.agent.id,
          newFocusedAgentTitle: details.agent.title,
        };
      }

      case "list_pending_permissions": {
        const result = await paseo.agents.list({ page: { limit: 50 } } as never);
        const items = (result.entries ?? [])
          .map((e) => e.agent)
          .filter(
            (a: any) => a && Array.isArray(a.pendingPermissions) && a.pendingPermissions.length > 0,
          )
          .map((a: any) => ({
            agentId: a.id,
            agentTitle: a.title ?? a.id,
            permissions: summarizePermissions(a.pendingPermissions),
          }));
        return { outputJson: serializeBounded({ ok: true, items }) };
      }

      case "end_voice_session": {
        return {
          outputJson: JSON.stringify({ ok: true, ending: true }),
          endVoiceSession: true,
        };
      }

      default:
        return errorOutput(`Unknown tool: ${input.name}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return errorOutput(message);
  }
}
