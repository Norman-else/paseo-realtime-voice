import type { FocusMode, VoiceAgentEvent } from "../shared/voice";
import type { PaseoLike } from "./paseo-types";
import { extractTimelineMessages } from "./session-config";

const MAX_SUMMARY_CHARS = 600;

function trimSummary(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= MAX_SUMMARY_CHARS) return normalized;
  return `${normalized.slice(0, MAX_SUMMARY_CHARS - 1)}…`;
}

export async function startAgentWatcher(input: {
  paseo: PaseoLike;
  getTrackedIds: () => Set<string>;
  getFocusMode: () => FocusMode;
  onEvent: (event: VoiceAgentEvent) => void;
}): Promise<() => Promise<void>> {
  const { paseo, getTrackedIds, getFocusMode, onEvent } = input;
  const lastStatus = new Map<string, string>();
  const lastPermissionCount = new Map<string, number>();
  const agentTitles = new Map<string, string>();
  const seenKeys = new Set<string>();
  let closed = false;

  const shouldWatch = (agentId: string): boolean => {
    if (getFocusMode() === "global") return true;
    return getTrackedIds().has(agentId);
  };

  const emitOnce = (event: VoiceAgentEvent) => {
    if (closed) return;
    if (seenKeys.has(event.eventKey)) return;
    seenKeys.add(event.eventKey);
    if (seenKeys.size > 500) {
      const oldest = seenKeys.values().next().value;
      if (oldest) seenKeys.delete(oldest);
    }
    onEvent(event);
  };

  async function summarizeLastAssistantMessage(agentId: string): Promise<string> {
    try {
      const page = await paseo.agents.ref(agentId).timeline.refetch({ limit: 8 });
      const messages = extractTimelineMessages(page.entries ?? [], 6, MAX_SUMMARY_CHARS);
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].role === "assistant" && messages[i].text.length > 0) {
          return trimSummary(messages[i].text);
        }
      }
      return "Turn finished.";
    } catch {
      return "Turn finished.";
    }
  }

  async function summarizePermission(agentId: string): Promise<{ title: string; summary: string }> {
    let title = agentTitles.get(agentId) ?? agentId;
    try {
      const refreshed = await paseo.agents.ref(agentId).refresh();
      const agent = refreshed?.agent;
      if (agent) {
        title = agent.title ?? agent.id;
        agentTitles.set(agentId, title);
        const first = Array.isArray(agent.pendingPermissions) ? agent.pendingPermissions[0] : null;
        if (first) {
          const p = first as unknown as Record<string, unknown>;
          const label =
            (typeof p.title === "string" && p.title) ||
            (typeof p.name === "string" && p.name) ||
            "tool action";
          return {
            title,
            summary: trimSummary(
              `Waiting for permission approval in Paseo UI: ${label}.`,
            ),
          };
        }
      }
    } catch {
      // Fall through to generic permission message
    }
    return {
      title,
      summary: "Waiting for permission approval in Paseo UI.",
    };
  }

  const listResult = await paseo.agents
    .list({ subscribe: {} } as never)
    .catch(() => ({ entries: [], subscription: undefined }));

  for (const entry of listResult.entries ?? []) {
    const agent = entry.agent;
    if (!agent) continue;
    lastStatus.set(agent.id, agent.status);
    agentTitles.set(agent.id, agent.title ?? agent.id);
    lastPermissionCount.set(
      agent.id,
      Array.isArray(agent.pendingPermissions) ? agent.pendingPermissions.length : 0,
    );
  }

  const unsubUpdates = paseo.agents.subscribe((update) => {
    if (closed) return;
    if (update.kind === "remove") {
      lastStatus.delete(update.agentId);
      lastPermissionCount.delete(update.agentId);
      agentTitles.delete(update.agentId);
      return;
    }
    const agent = update.agent;
    const prevStatus = lastStatus.get(agent.id);
    const prevPerms = lastPermissionCount.get(agent.id) ?? 0;
    const permCount = Array.isArray(agent.pendingPermissions)
      ? agent.pendingPermissions.length
      : 0;
    const title = agent.title ?? agentTitles.get(agent.id) ?? agent.id;

    lastStatus.set(agent.id, agent.status);
    lastPermissionCount.set(agent.id, permCount);
    agentTitles.set(agent.id, title);

    if (!shouldWatch(agent.id)) return;

    const stamp = agent.updatedAt ?? "";
    if (prevStatus === "running" && agent.status === "idle") {
      const eventKey = `finished:${agent.id}:${stamp}`;
      if (seenKeys.has(eventKey)) return;
      void summarizeLastAssistantMessage(agent.id).then((summary) => {
        emitOnce({
          type: "agent_finished",
          agentId: agent.id,
          agentTitle: title,
          summary,
          eventKey,
        });
      });
    } else if (prevStatus === "running" && agent.status === "error") {
      const rawErr =
        typeof (agent as unknown as { lastError?: unknown }).lastError === "string"
          ? ((agent as unknown as { lastError: string }).lastError)
          : "Agent encountered an error.";
      emitOnce({
        type: "agent_error",
        agentId: agent.id,
        agentTitle: title,
        summary: trimSummary(rawErr),
        eventKey: `error:${agent.id}:${stamp}`,
      });
    } else if (permCount > prevPerms) {
      const first = (agent.pendingPermissions?.[0] ?? null) as unknown as Record<string, unknown> | null;
      const label =
        (first && typeof first.title === "string" && first.title) ||
        (first && typeof first.name === "string" && first.name) ||
        "tool action";
      emitOnce({
        type: "agent_permission",
        agentId: agent.id,
        agentTitle: title,
        summary: trimSummary(`Waiting for permission approval in Paseo UI: ${label}.`),
        eventKey: `permission:${agent.id}:${permCount}:${stamp}`,
      });
    }
  });

  const attentionSub = paseo.agents.subscribeAttention((event) => {
    if (closed || event.type !== "attention") return;
    if (!shouldWatch(event.agentId)) return;
    if (event.reason === "permission") {
      const eventKey = `permission:${event.agentId}:${event.timestamp}`;
      if (seenKeys.has(eventKey)) return;
      void summarizePermission(event.agentId).then(({ title, summary }) => {
        emitOnce({
          type: "agent_permission",
          agentId: event.agentId,
          agentTitle: title,
          summary,
          eventKey,
        });
      });
    }
  });
  await attentionSub.ready.catch(() => {});

  return async () => {
    if (closed) return;
    closed = true;
    try {
      unsubUpdates();
    } catch {
      // ignore cleanup error
    }
    try {
      await attentionSub.release();
    } catch {
      try {
        attentionSub();
      } catch {
        // ignore
      }
    }
    try {
      await listResult.subscription?.release();
    } catch {
      // ignore
    }
  };
}
