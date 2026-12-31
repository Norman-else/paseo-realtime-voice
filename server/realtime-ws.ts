import WebSocket from "ws";
import { HttpsProxyAgent } from "https-proxy-agent";
import type { RealtimeSettingsValues } from "../shared/settings";
import type {
  DictationDownstreamEvent,
  FocusMode,
  VoiceAgentEvent,
  WsControlCommand,
  WsDownstreamEvent,
} from "../shared/voice";
import { startAgentWatcher } from "./agent-watcher";
import { executePaseoTool, REALTIME_TOOL_DEFINITIONS } from "./paseo-tools";
import type { PaseoLike } from "./paseo-types";
import { redactSecret } from "./realtime-webrtc";
import {
  buildDictationSessionConfig,
  buildInitialContextBriefing,
  buildRealtimeSessionConfig,
  normalizeRealtimeEndpoints,
} from "./session-config";

interface ActiveWsSession {
  kind: "voice" | "dictation";
  ws: WebSocket;
  apiKey: string;
  sendJson: (payload: Record<string, unknown>) => void;
  setFocus?: (agentId: string | null, focusMode?: FocusMode) => void;
  markResponseInFlight?: () => void;
  close: (reason?: string) => Promise<void>;
}

function resolveProxyAgent(targetUrl: string): HttpsProxyAgent<string> | undefined {
  let host = "";
  try {
    host = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
    return undefined;
  }
  const proxyUrl =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy;
  if (!proxyUrl || !proxyUrl.trim()) return undefined;
  try {
    return new HttpsProxyAgent(proxyUrl.trim());
  } catch {
    return undefined;
  }
}

function formatAnnouncementPrompt(event: VoiceAgentEvent): string {
  if (event.type === "agent_finished") {
    return `[Paseo Agent Update] Agent "${event.agentTitle}" (${event.agentId}) finished its turn. Summary: ${event.summary}. Briefly tell the user aloud what finished.`;
  }
  if (event.type === "agent_error") {
    return `[Paseo Agent Update] Agent "${event.agentTitle}" (${event.agentId}) encountered an error: ${event.summary}. Briefly notify the user aloud.`;
  }
  return `[Paseo Agent Update] Agent "${event.agentTitle}" (${event.agentId}) needs permission approval in Paseo UI: ${event.summary}. Briefly inform the user aloud.`;
}

export class RealtimeWsManager {
  private readonly sessions = new Map<string, ActiveWsSession>();

  async startVoiceSession(input: {
    sessionId: string;
    apiKey: string;
    settings: RealtimeSettingsValues;
    paseo: PaseoLike;
    hostName: string;
    focusedAgentId?: string;
    workspaceId?: string;
    focusMode: FocusMode;
    signal: AbortSignal;
    push: (event: WsDownstreamEvent) => Promise<void>;
  }): Promise<() => Promise<void>> {
    const existing = this.sessions.get(input.sessionId);
    if (existing) {
      await existing.close("Replaced by new session");
    }

    const { realtimeWsUrl } = normalizeRealtimeEndpoints(input.settings.baseUrl);
    const wsUrl = realtimeWsUrl({ model: input.settings.model });
    if (input.signal.aborted) {
      return async () => {};
    }

    const { briefing, focusedAgentTitle } = await buildInitialContextBriefing(input.paseo, {
      focusedAgentId: input.focusedAgentId,
      workspaceId: input.workspaceId,
      hostName: input.hostName,
    });

    if (input.signal.aborted) {
      return async () => {};
    }

    const sessionConfig = buildRealtimeSessionConfig({
      settings: input.settings,
      transport: "websocket",
      contextBriefing: briefing,
      tools: REALTIME_TOOL_DEFINITIONS,
    });

    let focusedAgentId = input.focusedAgentId;
    let focusMode: FocusMode = input.focusMode;
    const trackedIds = new Set<string>(focusedAgentId ? [focusedAgentId] : []);
    let responseInFlight = false;
    let pendingToolCalls = 0;
    let pendingToolResponseCreate = false;
    const queuedAnnouncements: VoiceAgentEvent[] = [];
    let closed = false;
    let stopWatcher: (() => Promise<void>) | null = null;

    const agent = resolveProxyAgent(wsUrl);
    const ws = new WebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${input.apiKey}`,
      },
      handshakeTimeout: 15_000,
      ...(agent ? { agent } : {}),
    });

    const sendJson = (payload: Record<string, unknown>) => {
      if (closed || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify(payload));
    };

    const safePush = (event: WsDownstreamEvent) => {
      if (closed || input.signal.aborted) return;
      void input.push(event).catch(() => {});
    };

    const flushQueuedAnnouncements = () => {
      if (closed || responseInFlight || pendingToolCalls > 0 || queuedAnnouncements.length === 0) {
        return;
      }
      const batch = queuedAnnouncements.splice(0, queuedAnnouncements.length);
      const text = batch.map(formatAnnouncementPrompt).join("\n");
      sendJson({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text }],
        },
      });
      sendJson({ type: "response.create" });
      responseInFlight = true;
    };

    const onAbort = () => {
      void closeSession("Client disconnected");
    };

    const closeSession = async (reason?: string) => {
      if (closed) return;
      closed = true;
      input.signal.removeEventListener("abort", onAbort);
      this.sessions.delete(input.sessionId);
      if (stopWatcher) {
        const release = stopWatcher;
        stopWatcher = null;
        await release().catch(() => {});
      }
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close();
        } catch {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }
      }
      if (!input.signal.aborted) {
        void input.push({ type: "closed", ...(reason ? { reason } : {}) }).catch(() => {});
      }
    };

    input.signal.addEventListener("abort", onAbort, { once: true });

    try {
      await new Promise<void>((resolve, reject) => {
        if (closed || input.signal.aborted) {
          resolve();
          return;
        }
        const onOpen = () => {
          ws.off("error", onConnectError);
          ws.off("close", onEarlyClose);
          resolve();
        };
        const onConnectError = (err: Error) => {
          ws.off("open", onOpen);
          ws.off("close", onEarlyClose);
          reject(new Error(redactSecret(err.message || "WebSocket connection failed", input.apiKey)));
        };
        const onEarlyClose = () => {
          ws.off("open", onOpen);
          ws.off("error", onConnectError);
          resolve();
        };
        ws.once("open", onOpen);
        ws.once("error", onConnectError);
        ws.once("close", onEarlyClose);
      });
    } catch (err) {
      await closeSession("Connection failed");
      throw err;
    }

    if (closed || input.signal.aborted) {
      await closeSession("Aborted during connect");
      return async () => {};
    }

    this.sessions.set(input.sessionId, {
      kind: "voice",
      ws,
      apiKey: input.apiKey,
      sendJson,
      setFocus: (nextAgentId, nextMode) => {
        focusedAgentId = nextAgentId ?? undefined;
        if (nextAgentId) trackedIds.add(nextAgentId);
        if (nextMode) focusMode = nextMode;
      },
      markResponseInFlight: () => {
        responseInFlight = true;
      },
      close: closeSession,
    });

    sendJson({
      type: "session.update",
      session: sessionConfig,
    });

    ws.on("message", (raw) => {
      if (closed) return;
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      const type = String(msg.type ?? "");

      if (type === "input_audio_buffer.speech_started") {
        safePush({ type: "barge_in" });
        safePush({ type: "state", speakingState: "listening" });
        return;
      }

      if (type === "input_audio_buffer.speech_stopped") {
        safePush({ type: "state", speakingState: "thinking" });
        return;
      }

      if (type === "response.created") {
        responseInFlight = true;
        safePush({ type: "state", speakingState: "thinking" });
        return;
      }

      if (type === "response.output_audio.delta" || type === "response.audio.delta") {
        if (typeof msg.delta === "string" && msg.delta.length > 0) {
          safePush({ type: "state", speakingState: "speaking" });
          safePush({ type: "audio", pcm16Base64: msg.delta });
        }
        return;
      }

      if (
        type === "response.output_audio_transcript.delta" ||
        type === "response.audio_transcript.delta" ||
        type === "response.output_text.delta" ||
        type === "response.text.delta"
      ) {
        if (typeof msg.delta === "string") {
          safePush({
            type: "transcript",
            role: "assistant",
            itemId: String(msg.item_id ?? msg.response_id ?? "assistant"),
            delta: msg.delta,
            done: false,
          });
        }
        return;
      }

      if (
        type === "response.output_audio_transcript.done" ||
        type === "response.audio_transcript.done" ||
        type === "response.output_text.done" ||
        type === "response.text.done"
      ) {
        const finalText =
          typeof msg.transcript === "string"
            ? msg.transcript
            : typeof msg.text === "string"
              ? msg.text
              : null;
        if (finalText !== null) {
          safePush({
            type: "transcript",
            role: "assistant",
            itemId: String(msg.item_id ?? msg.response_id ?? "assistant"),
            text: finalText,
            done: true,
          });
        }
        return;
      }

      if (type === "conversation.item.input_audio_transcription.completed") {
        const transcript = typeof msg.transcript === "string" ? msg.transcript.trim() : "";
        if (transcript) {
          safePush({
            type: "transcript",
            role: "user",
            itemId: String(msg.item_id ?? `user_${Date.now()}`),
            text: transcript,
            done: true,
          });
        }
        return;
      }

      if (type === "response.function_call_arguments.done") {
        const callId = String(msg.call_id ?? `call_${Date.now()}`);
        const name = String(msg.name ?? "");
        const argumentsJson = typeof msg.arguments === "string" ? msg.arguments : "{}";
        pendingToolCalls += 1;
        pendingToolResponseCreate = true;
        safePush({
          type: "tool_event",
          callId,
          name,
          phase: "started",
          summary: `Running ${name}...`,
        });

        const finishOneTool = (outputJson: string, summary: string) => {
          pendingToolCalls = Math.max(0, pendingToolCalls - 1);
          if (closed) return;
          safePush({
            type: "tool_event",
            callId,
            name,
            phase: "finished",
            summary,
          });
          sendJson({
            type: "conversation.item.create",
            item: {
              type: "function_call_output",
              call_id: callId,
              output: outputJson,
            },
          });
          if (pendingToolCalls === 0 && pendingToolResponseCreate) {
            pendingToolResponseCreate = false;
            sendJson({ type: "response.create" });
            responseInFlight = true;
          }
        };

        void executePaseoTool(input.paseo, {
          name,
          argumentsJson,
          focusedAgentId,
        })
          .then((result) => {
            if (closed) {
              pendingToolCalls = Math.max(0, pendingToolCalls - 1);
              return;
            }
            if (result.trackedAgentId) trackedIds.add(result.trackedAgentId);
            if (result.newFocusedAgentId) {
              focusedAgentId = result.newFocusedAgentId;
              trackedIds.add(result.newFocusedAgentId);
              safePush({
                type: "focus_changed",
                agentId: result.newFocusedAgentId,
                agentTitle: result.newFocusedAgentTitle ?? result.newFocusedAgentId,
              });
            }
            if (result.endVoiceSession) {
              safePush({ type: "end_session" });
            }
            finishOneTool(result.outputJson, `Completed ${name}`);
          })
          .catch((err) => {
            const errMsg = err instanceof Error ? err.message : String(err);
            finishOneTool(JSON.stringify({ ok: false, error: errMsg }), `Failed ${name}: ${errMsg}`);
          });
        return;
      }

      if (type === "response.done") {
        responseInFlight = false;
        safePush({ type: "state", speakingState: "idle" });
        flushQueuedAnnouncements();
        return;
      }

      if (type === "error") {
        const errCode = typeof msg.error?.code === "string" ? msg.error.code : "";
        const rawErr =
          typeof msg.error?.message === "string"
            ? msg.error.message
            : JSON.stringify(msg.error ?? msg);
        safePush({ type: "error", message: redactSecret(rawErr, input.apiKey) });
        if (errCode !== "conversation_already_has_active_response") {
          responseInFlight = false;
          safePush({ type: "state", speakingState: "idle" });
          flushQueuedAnnouncements();
        }
      }
    });

    ws.on("error", (err) => {
      safePush({
        type: "error",
        message: redactSecret(err.message || "Upstream Realtime WebSocket error", input.apiKey),
      });
    });

    ws.on("close", (code, reasonBuf) => {
      const reasonText = reasonBuf?.toString("utf8") || `WebSocket closed (${code})`;
      void closeSession(redactSecret(reasonText, input.apiKey));
    });

    if (input.settings.autoAnnounce && !closed && !input.signal.aborted) {
      const watcherCleanup = await startAgentWatcher({
        paseo: input.paseo,
        getTrackedIds: () => trackedIds,
        getFocusMode: () => focusMode,
        onEvent: (event) => {
          if (closed) return;
          safePush({
            type: "notice",
            message: `${event.agentTitle}: ${event.summary}`,
          });
          queuedAnnouncements.push(event);
          flushQueuedAnnouncements();
        },
      });
      if (closed || input.signal.aborted) {
        await watcherCleanup().catch(() => {});
        return async () => {};
      }
      stopWatcher = watcherCleanup;
    }

    safePush({ type: "ready", focusedAgentTitle });

    return async () => {
      await closeSession("Stopped");
    };
  }

  async startDictationSession(input: {
    sessionId: string;
    apiKey: string;
    settings: RealtimeSettingsValues;
    signal: AbortSignal;
    push: (event: DictationDownstreamEvent) => Promise<void>;
  }): Promise<() => Promise<void>> {
    const existing = this.sessions.get(input.sessionId);
    if (existing) {
      await existing.close("Replaced by new dictation session");
    }

    if (input.signal.aborted) {
      return async () => {};
    }

    const { realtimeWsUrl } = normalizeRealtimeEndpoints(input.settings.baseUrl);
    const wsUrl = realtimeWsUrl({ intent: "transcription" });
    const sessionConfig = buildDictationSessionConfig({
      settings: input.settings,
      transport: "websocket",
    });

    let closed = false;
    const agent = resolveProxyAgent(wsUrl);
    const ws = new WebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${input.apiKey}`,
      },
      handshakeTimeout: 15_000,
      ...(agent ? { agent } : {}),
    });

    const sendJson = (payload: Record<string, unknown>) => {
      if (closed || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify(payload));
    };

    const safePush = (event: DictationDownstreamEvent) => {
      if (closed || input.signal.aborted) return;
      void input.push(event).catch(() => {});
    };

    const onAbort = () => {
      void closeSession("Client disconnected");
    };

    const closeSession = async (reason?: string) => {
      if (closed) return;
      closed = true;
      input.signal.removeEventListener("abort", onAbort);
      this.sessions.delete(input.sessionId);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close();
        } catch {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }
      }
      if (!input.signal.aborted) {
        void input.push({ type: "closed", ...(reason ? { reason } : {}) }).catch(() => {});
      }
    };

    input.signal.addEventListener("abort", onAbort, { once: true });

    try {
      await new Promise<void>((resolve, reject) => {
        if (closed || input.signal.aborted) {
          resolve();
          return;
        }
        const onOpen = () => {
          ws.off("error", onConnectError);
          ws.off("close", onEarlyClose);
          resolve();
        };
        const onConnectError = (err: Error) => {
          ws.off("open", onOpen);
          ws.off("close", onEarlyClose);
          reject(new Error(redactSecret(err.message || "Dictation WebSocket failed", input.apiKey)));
        };
        const onEarlyClose = () => {
          ws.off("open", onOpen);
          ws.off("error", onConnectError);
          resolve();
        };
        ws.once("open", onOpen);
        ws.once("error", onConnectError);
        ws.once("close", onEarlyClose);
      });
    } catch (err) {
      await closeSession("Connection failed");
      throw err;
    }

    if (closed || input.signal.aborted) {
      await closeSession("Aborted during connect");
      return async () => {};
    }

    this.sessions.set(input.sessionId, {
      kind: "dictation",
      ws,
      apiKey: input.apiKey,
      sendJson,
      close: closeSession,
    });

    sendJson({
      type: "session.update",
      session: sessionConfig,
    });

    ws.on("message", (raw) => {
      if (closed) return;
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      const type = String(msg.type ?? "");
      if (type === "conversation.item.input_audio_transcription.delta") {
        if (typeof msg.delta === "string" && msg.delta.length > 0) {
          safePush({
            type: "delta",
            itemId: String(msg.item_id ?? "dictation"),
            delta: msg.delta,
          });
        }
        return;
      }
      if (type === "conversation.item.input_audio_transcription.completed") {
        const text = typeof msg.transcript === "string" ? msg.transcript.trim() : "";
        if (text) {
          safePush({
            type: "completed",
            itemId: String(msg.item_id ?? `dict_${Date.now()}`),
            text,
          });
        }
        return;
      }
      if (type === "error") {
        const rawErr =
          typeof msg.error?.message === "string"
            ? msg.error.message
            : JSON.stringify(msg.error ?? msg);
        safePush({ type: "error", message: redactSecret(rawErr, input.apiKey) });
      }
    });

    ws.on("error", (err) => {
      safePush({
        type: "error",
        message: redactSecret(err.message || "Dictation WebSocket error", input.apiKey),
      });
    });

    ws.on("close", (code, reasonBuf) => {
      const reasonText = reasonBuf?.toString("utf8") || `WebSocket closed (${code})`;
      void closeSession(redactSecret(reasonText, input.apiKey));
    });

    safePush({ type: "ready" });

    return async () => {
      input.signal.removeEventListener("abort", onAbort);
      await closeSession("Stopped");
    };
  }

  sendAudio(sessionId: string, audioBase64: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.sendJson({
      type: "input_audio_buffer.append",
      audio: audioBase64,
    });
    return true;
  }

  async control(sessionId: string, command: WsControlCommand): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    switch (command.action) {
      case "interrupt":
        session.sendJson({ type: "response.cancel" });
        return true;
      case "commit":
        session.sendJson({ type: "input_audio_buffer.commit" });
        return true;
      case "update_focus":
        session.setFocus?.(command.focusedAgentId, command.focusMode);
        if (command.focusedAgentId) {
          session.sendJson({
            type: "conversation.item.create",
            item: {
              type: "message",
              role: "user",
              content: [
                {
                  type: "input_text",
                  text: `[Paseo Context Update] The user switched focus to agent ${command.focusedAgentId}. Call get_focused_agent_context if you need its latest turns.`,
                },
              ],
            },
          });
        }
        return true;
      case "send_text":
        session.sendJson({
          type: "conversation.item.create",
          item: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: command.text }],
          },
        });
        session.sendJson({ type: "response.create" });
        session.markResponseInFlight?.();
        return true;
      case "close":
        await session.close("Closed by user");
        return true;
    }
  }

  async closeAll(): Promise<void> {
    const list = Array.from(this.sessions.values());
    await Promise.all(list.map((s) => s.close("Plugin stopping")));
    this.sessions.clear();
  }
}
