import type { RealtimeSettingsValues } from "../shared/settings";
import type { PaseoLike, RealtimeToolDefinition } from "./paseo-types";

export interface NormalizedRealtimeEndpoints {
  callsHttpUrl: string;
  realtimeWsUrl: (query: Record<string, string>) => string;
}

const MAX_BRIEFING_CHARS = 3200;

export function normalizeRealtimeEndpoints(baseUrl: string): NormalizedRealtimeEndpoints {
  const trimmed = baseUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Realtime baseUrl: "${baseUrl}"`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Realtime baseUrl must use http:// or https:// (got ${parsed.protocol})`);
  }
  let cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (cleanPath === "" && parsed.hostname.toLowerCase() === "api.openai.com") {
    cleanPath = "/v1";
  }
  const httpBase = `${parsed.protocol}//${parsed.host}${cleanPath}`;
  const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  const wsBase = `${wsProtocol}//${parsed.host}${cleanPath}`;

  return {
    callsHttpUrl: `${httpBase}/realtime/calls`,
    realtimeWsUrl(query: Record<string, string>) {
      const search = new URLSearchParams(query).toString();
      return search ? `${wsBase}/realtime?${search}` : `${wsBase}/realtime`;
    },
  };
}

function truncateText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function extractTimelineMessages(
  entries: ReadonlyArray<{ item?: unknown; timestamp?: string }>,
  limit: number,
  perMessageMaxChars = 600,
): Array<{ role: "user" | "assistant" | "error" | "tool"; text: string; timestamp?: string }> {
  const collected: Array<{ role: "user" | "assistant" | "error" | "tool"; text: string; timestamp?: string }> = [];
  for (const entry of entries) {
    const item = entry.item as Record<string, unknown> | undefined;
    if (!item || typeof item.type !== "string") continue;
    if (item.type === "user_message" && typeof item.text === "string") {
      collected.push({
        role: "user",
        text: truncateText(item.text, perMessageMaxChars),
        timestamp: entry.timestamp,
      });
    } else if (item.type === "assistant_message" && typeof item.text === "string") {
      collected.push({
        role: "assistant",
        text: truncateText(item.text, perMessageMaxChars),
        timestamp: entry.timestamp,
      });
    } else if (item.type === "error" && typeof item.message === "string") {
      collected.push({
        role: "error",
        text: truncateText(item.message, perMessageMaxChars),
        timestamp: entry.timestamp,
      });
    }
  }
  return collected.slice(-Math.max(1, limit));
}

export async function buildInitialContextBriefing(
  paseo: PaseoLike,
  input: {
    focusedAgentId?: string;
    workspaceId?: string;
    hostName?: string;
  },
): Promise<{ briefing: string; focusedAgentTitle: string | null }> {
  const lines: string[] = [];
  if (input.hostName) {
    lines.push(`Host: ${input.hostName}`);
  }

  let focusedAgentTitle: string | null = null;

  try {
    const [wsList, agentList] = await Promise.all([
      paseo.workspaces.list({ page: { limit: 20 } } as never).catch(() => ({ entries: [] })),
      paseo.agents.list({ page: { limit: 30 } } as never).catch(() => ({ entries: [] })),
    ]);

    const agents = (agentList.entries ?? []).map((entry) => entry.agent).filter(Boolean);
    const runningCount = agents.filter((a) => a.status === "running").length;
    const permissionCount = agents.filter(
      (a) => Array.isArray(a.pendingPermissions) && a.pendingPermissions.length > 0,
    ).length;

    lines.push(
      `Environment: ${wsList.entries?.length ?? 0} active workspaces, ${agents.length} agents (${runningCount} running, ${permissionCount} awaiting permission).`,
    );
  } catch {
    // Non-fatal: continue with focused agent context if available.
  }

  if (input.focusedAgentId) {
    try {
      const handle = paseo.agents.ref(input.focusedAgentId);
      const [refreshed, timeline] = await Promise.all([
        handle.refresh().catch(() => null),
        handle.timeline.refetch({ limit: 12 }).catch(() => null),
      ]);
      const agent = refreshed?.agent ?? timeline?.agent ?? null;
      if (agent) {
        focusedAgentTitle = agent.title ?? agent.id;
        lines.push(
          `Focused agent: "${focusedAgentTitle}" (id=${agent.id}, provider=${agent.provider}${agent.model ? `/${agent.model}` : ""}, status=${agent.status}, cwd=${agent.cwd})`,
        );
        if (Array.isArray(agent.pendingPermissions) && agent.pendingPermissions.length > 0) {
          lines.push(
            `Pending permissions on focused agent: ${agent.pendingPermissions.length} (inform the user to review/approve in Paseo UI).`,
          );
        }
      }
      if (timeline?.entries && timeline.entries.length > 0) {
        const recent = extractTimelineMessages(timeline.entries, 4, 420);
        if (recent.length > 0) {
          lines.push("Recent conversation on focused agent:");
          for (const msg of recent) {
            lines.push(`- ${msg.role}: ${msg.text}`);
          }
        }
      }
    } catch {
      lines.push(`Focused agent ID: ${input.focusedAgentId} (context unavailable on connect).`);
    }
  } else if (input.workspaceId) {
    lines.push(`Focused workspace ID: ${input.workspaceId}`);
  } else {
    lines.push("No specific agent is focused yet (global host orchestration mode).");
  }

  const joined = lines.join("\n");
  const briefing =
    joined.length <= MAX_BRIEFING_CHARS
      ? joined
      : `${joined.slice(0, MAX_BRIEFING_CHARS - 1)}…`;

  return { briefing, focusedAgentTitle };
}

function buildSystemInstructions(
  settings: RealtimeSettingsValues,
  contextBriefing: string,
): string {
  const sections = [
    [
      "You are the user's real-time voice coding orchestrator inside Paseo.",
      "Reply concisely in spoken conversational style matching the user's language (Chinese or English).",
      "Never read long code diffs, file paths, or stack traces verbatim unless explicitly asked — summarize what changed, what passed/failed, and what needs attention.",
      "When the user talks about 'this agent', 'it', or the current task without naming another agent, act on the focused agent using your Paseo tools.",
      "You can also inspect other workspaces/agents, switch focus with set_focus_agent, queue or steer prompts with send_agent_prompt, and start new agents with create_agent.",
      "Default to behavior='queue' when sending prompts to a busy agent unless the user explicitly asks to interrupt or steer immediately.",
      "Never claim you approved a permission request — report pending permissions clearly and tell the user to approve or deny them in the Paseo UI.",
      "When the user asks to exit voice mode, close the voice interface, hang up, or stop listening (e.g. '退出语音模式', '关闭语音', '挂断', 'stop voice mode'), immediately call end_voice_session and reply with at most 1-2 short words (or silence) so the voice UI closes right away.",
      "Ignore faint, fragmented, or off-topic background speech from people nearby that is clearly not addressed to you or related to Paseo/software work — never repeat your previous response due to bystander chatter.",
    ].join(" "),
  ];

  if (settings.customInstructions.trim().length > 0) {
    sections.push(`User custom instructions:\n${settings.customInstructions.trim()}`);
  }

  if (contextBriefing.trim().length > 0) {
    sections.push(`Current Paseo context:\n${contextBriefing.trim()}`);
  }

  return sections.join("\n\n");
}

function buildTurnDetection(
  settings: RealtimeSettingsValues,
  forDictation = false,
): Record<string, unknown> {
  if (settings.vadMode === "server_vad") {
    const threshold =
      settings.noiseProtection === "strict"
        ? 0.86
        : settings.noiseProtection === "office"
          ? 0.78
          : 0.55;
    return {
      type: "server_vad",
      threshold,
      prefix_padding_ms: 300,
      silence_duration_ms: settings.noiseProtection === "standard" ? 500 : 650,
      ...(forDictation ? {} : { interrupt_response: settings.allowInterrupt }),
    };
  }
  return {
    type: "semantic_vad",
    eagerness: settings.noiseProtection === "standard" ? "auto" : "low",
    ...(forDictation ? {} : { interrupt_response: settings.allowInterrupt }),
  };
}

function isNewGenTranscribeModel(model: string): boolean {
  return /^gpt-(?:live-)?transcribe(?:$|-)/i.test(model.trim());
}

function isLiveTranscribeModel(model: string): boolean {
  return /^gpt-live-transcribe(?:$|-)/i.test(model.trim());
}

function parseLanguageCodes(raw: string): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(/[\s,;]+/)) {
    const code = part.trim();
    if (code) seen.add(code);
  }
  return Array.from(seen);
}

function buildNoiseReduction(
  mode: RealtimeSettingsValues["noiseReduction"],
): { type: "near_field" | "far_field" } | null {
  if (mode === "off") return null;
  return { type: mode };
}

function buildTranscriptionConfig(
  model: string,
  settings: RealtimeSettingsValues,
): Record<string, unknown> {
  const transcription: Record<string, unknown> = { model };
  const codes = parseLanguageCodes(settings.language);
  if (codes.length > 0) {
    if (isNewGenTranscribeModel(model)) {
      transcription.languages = codes;
    } else {
      transcription.language = codes[0];
    }
  }
  const prompt = settings.transcriptionPrompt.trim();
  if (prompt.length > 0) {
    transcription.prompt = prompt;
  }
  return transcription;
}

export function buildRealtimeSessionConfig(input: {
  settings: RealtimeSettingsValues;
  transport: "webrtc" | "websocket";
  contextBriefing: string;
  tools: RealtimeToolDefinition[];
}): Record<string, unknown> {
  const { settings, transport, contextBriefing, tools } = input;
  // gpt-live-transcribe rejects VAD (turn_detection), so map to gpt-transcribe inside full-duplex voice calls.
  const realtimeTranscriptionModel = isLiveTranscribeModel(settings.transcriptionModel)
    ? "gpt-transcribe"
    : settings.transcriptionModel;

  const audioInput: Record<string, unknown> = {
    turn_detection: buildTurnDetection(settings),
    noise_reduction: buildNoiseReduction(settings.noiseReduction),
    transcription: buildTranscriptionConfig(realtimeTranscriptionModel, settings),
  };
  const audioOutput: Record<string, unknown> = {
    voice: settings.voice,
  };

  if (transport === "websocket") {
    audioInput.format = { type: "audio/pcm", rate: 24000 };
    audioOutput.format = { type: "audio/pcm", rate: 24000 };
  }

  return {
    type: "realtime",
    model: settings.model,
    instructions: buildSystemInstructions(settings, contextBriefing),
    audio: {
      input: audioInput,
      output: audioOutput,
    },
    tools,
  };
}

export function buildDictationSessionConfig(input: {
  settings: RealtimeSettingsValues;
  transport: "webrtc" | "websocket";
}): Record<string, unknown> {
  const { settings, transport } = input;
  const disableVad =
    transport === "websocket" || isLiveTranscribeModel(settings.transcriptionModel);

  const audioInput: Record<string, unknown> = {
    noise_reduction: buildNoiseReduction(settings.noiseReduction),
    transcription: buildTranscriptionConfig(settings.transcriptionModel, settings),
    turn_detection: disableVad ? null : buildTurnDetection(settings, true),
  };

  if (transport === "websocket") {
    audioInput.format = { type: "audio/pcm", rate: 24000 };
  }

  return {
    type: "transcription",
    audio: {
      input: audioInput,
    },
  };
}
