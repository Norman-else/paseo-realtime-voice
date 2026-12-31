import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { startAgentWatcher } from "../server/agent-watcher";
import type { VoiceAgentEvent } from "../shared/voice";
import type { PaseoLike } from "../server/paseo-types";

describe("startAgentWatcher", () => {
  test("emits agent_finished with concise summary on running -> idle and deduplicates repeated idle snapshots", async () => {
    const updateListeners = new Set<(update: any) => void>();
    const attentionListeners = new Set<(event: any) => void>();
    let listReleased = false;
    let attentionReleased = false;

    const fakePaseo = {
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "ag_1",
                title: "Build API",
                status: "running",
                pendingPermissions: [],
              },
            },
          ],
          subscription: {
            release: async () => {
              listReleased = true;
            },
          },
        }),
        subscribe: (fn: (update: any) => void) => {
          updateListeners.add(fn);
          return () => updateListeners.delete(fn);
        },
        subscribeAttention: (fn: (event: any) => void) => {
          attentionListeners.add(fn);
          const unsub = () => {
            attentionReleased = true;
            attentionListeners.delete(fn);
          };
          return Object.assign(unsub, {
            ready: Promise.resolve(),
            release: async () => unsub(),
          });
        },
        ref: (id: string) => ({
          refresh: async () => ({
            agent: { id, title: "Build API", status: "idle", pendingPermissions: [] },
          }),
          timeline: {
            refetch: async () => ({
              entries: [
                {
                  item: {
                    type: "assistant_message",
                    text: `Finished implementing ${"details ".repeat(120)}`,
                  },
                  timestamp: "2026-12-31T00:05:00Z",
                },
              ],
            }),
          },
        }),
      },
    } as unknown as PaseoLike;

    const events: VoiceAgentEvent[] = [];
    const tracked = new Set(["ag_1"]);
    const stop = await startAgentWatcher({
      paseo: fakePaseo,
      getTrackedIds: () => tracked,
      getFocusMode: () => "follow_active",
      onEvent: (event) => events.push(event),
    });

    for (const fn of updateListeners) {
      fn({
        kind: "upsert",
        agent: {
          id: "ag_1",
          title: "Build API",
          status: "idle",
          updatedAt: "2026-12-31T00:05:00Z",
          pendingPermissions: [],
        },
      });
    }
    await new Promise((r) => setTimeout(r, 20));

    // Repeated idle snapshot with same updatedAt must not emit a duplicate announcement.
    for (const fn of updateListeners) {
      fn({
        kind: "upsert",
        agent: {
          id: "ag_1",
          title: "Build API",
          status: "idle",
          updatedAt: "2026-12-31T00:05:00Z",
          pendingPermissions: [],
        },
      });
    }
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(events.length, 1);
    assert.equal(events[0].type, "agent_finished");
    assert.equal(events[0].agentId, "ag_1");
    assert.ok(events[0].summary.length <= 600);
    assert.match(events[0].summary, /Finished implementing/);

    await stop();
    assert.equal(listReleased, true);
    assert.equal(attentionReleased, true);
  });

  test("filters untracked agents in follow_active mode but emits all in global mode, and handles timeline errors", async () => {
    const updateListeners = new Set<(update: any) => void>();
    const attentionListeners = new Set<(event: any) => void>();

    const fakePaseo = {
      agents: {
        list: async () => ({
          entries: [
            { agent: { id: "ag_1", title: "Tracked", status: "running", pendingPermissions: [] } },
            { agent: { id: "ag_other", title: "Other", status: "running", pendingPermissions: [] } },
          ],
          subscription: { release: async () => {} },
        }),
        subscribe: (fn: (update: any) => void) => {
          updateListeners.add(fn);
          return () => updateListeners.delete(fn);
        },
        subscribeAttention: (fn: (event: any) => void) => {
          attentionListeners.add(fn);
          const unsub = () => attentionListeners.delete(fn);
          return Object.assign(unsub, {
            ready: Promise.resolve(),
            release: async () => unsub(),
          });
        },
        ref: (id: string) => ({
          refresh: async () => ({
            agent: {
              id,
              title: id === "ag_other" ? "Other" : "Tracked",
              status: "error",
              lastError: "Rate limited",
              pendingPermissions: [{ id: "p1", name: "bash", title: "Run rm" }],
            },
          }),
          timeline: {
            refetch: async () => {
              throw new Error("timeline unavailable");
            },
          },
        }),
      },
    } as unknown as PaseoLike;

    const events: VoiceAgentEvent[] = [];
    let focusMode: "follow_active" | "global" = "follow_active";
    const stop = await startAgentWatcher({
      paseo: fakePaseo,
      getTrackedIds: () => new Set(["ag_1"]),
      getFocusMode: () => focusMode,
      onEvent: (event) => events.push(event),
    });

    // Untracked agent finishes in follow_active mode -> ignored
    for (const fn of updateListeners) {
      fn({
        kind: "upsert",
        agent: { id: "ag_other", title: "Other", status: "idle", updatedAt: "t1", pendingPermissions: [] },
      });
    }
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(events.length, 0);

    // Tracked agent errors (even though timeline.refetch throws) -> emitted
    for (const fn of updateListeners) {
      fn({
        kind: "upsert",
        agent: {
          id: "ag_1",
          title: "Tracked",
          status: "error",
          lastError: "Rate limited",
          updatedAt: "t2",
          pendingPermissions: [],
        },
      });
    }
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "agent_error");

    // Switch to global mode -> permission attention on ag_other IS emitted
    focusMode = "global";
    for (const fn of attentionListeners) {
      fn({
        type: "attention",
        agentId: "ag_other",
        reason: "permission",
        timestamp: "t3",
      });
    }
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(events.length, 2);
    assert.equal(events[1].type, "agent_permission");
    assert.equal(events[1].agentId, "ag_other");

    await stop();
  });
});
