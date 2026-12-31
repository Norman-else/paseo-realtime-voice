import type {
  PluginClientContext,
  PluginSubscriptionHandle,
} from "@getpaseo/plugin/client";
import {
  DEFAULT_REALTIME_SETTINGS,
  type RealtimeSettingsValues,
} from "../shared/settings";
import {
  executeToolRpc,
  sendComposerPromptRpc,
  watchEventsSub,
  webrtcConnectRpc,
  webrtcDictationConnectRpc,
  wsControlRpc,
  wsDictationSessionSub,
  wsSendAudioRpc,
  wsSessionSub,
  type FocusMode,
  type VoiceAgentEvent,
  type VoiceSpeakingState,
} from "../shared/voice";
import { AudioCoordinator } from "./audio-coordinator";

export type VoiceCallStatus = "idle" | "connecting" | "connected" | "error";
export type DictationStatus = "idle" | "connecting" | "listening" | "committing" | "error";

const TOOL_ACTIVITY_LABELS: Record<string, string> = {
  send_agent_prompt: "正在发送指令给智能体...",
  get_focused_agent_context: "正在读取智能体上下文...",
  inspect_agent: "正在查看智能体状态...",
  list_workspaces: "正在查看工作区...",
  list_agents: "正在查看智能体列表...",
  create_agent: "正在创建新智能体...",
  set_focus_agent: "正在切换目标智能体...",
  list_pending_permissions: "正在检查待审批权限...",
  end_voice_session: "",
};

export function formatToolActivityLabel(toolName: string | null | undefined): string {
  if (!toolName) return "";
  if (Object.prototype.hasOwnProperty.call(TOOL_ACTIVITY_LABELS, toolName)) {
    return TOOL_ACTIVITY_LABELS[toolName];
  }
  return "正在处理...";
}

export interface TranscriptEntry {
  itemId: string;
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  done: boolean;
  timestamp: number;
}

export interface VoiceStoreSnapshot {
  callStatus: VoiceCallStatus;
  dictationStatus: DictationStatus;
  dictationStartedAt: number | null;
  dictationPreview: string;
  transport: "webrtc" | "websocket";
  muted: boolean;
  speakingState: VoiceSpeakingState;
  focusedAgentId: string | null;
  focusedAgentTitle: string | null;
  focusMode: FocusMode;
  activeTool: string | null;
  transcript: readonly TranscriptEntry[];
  liveCaption: { role: "user" | "assistant" | "system"; itemId: string; text: string } | null;
  lastNotice: string | null;
  disconnectNotice: string | null;
  error: string | null;
  isWebSupported: boolean;
  nativeTakeoverActive: boolean;
}

export interface ActiveVoiceDriverHandle {
  setMuted(muted: boolean): void;
  interrupt(): void;
  sendText(text: string): void;
  sendContextNote(text: string): void;
  close(): Promise<void>;
}

export interface ActiveDictationDriverHandle {
  commitAndClose(): Promise<void>;
  close(): Promise<void>;
}

export interface WsAudioBridgeHandle {
  setMuted(muted: boolean): void;
  enqueuePcm16Base64(pcm16Base64: string): void;
  flushPlayback(): void;
  setAssistantSpeaking(speaking: boolean): void;
  close(): Promise<void>;
}

export interface VoiceRuntimeDriver {
  isSupported(): boolean;
  startWebRtcVoice(opts: {
    noiseProtection?: RealtimeSettingsValues["noiseProtection"];
    exchangeSdp: (sdpOffer: string) => Promise<{
      sdpAnswer: string;
      callId: string | null;
      focusedAgentTitle: string | null;
    }>;
    executeTool: (input: { callId: string; name: string; argumentsJson: string }) => Promise<string>;
    onReady: (focusedAgentTitle: string | null) => void;
    onSpeakingState: (state: VoiceSpeakingState) => void;
    onTranscript: (ev: {
      role: "user" | "assistant" | "tool" | "system";
      itemId: string;
      delta?: string;
      text?: string;
      done: boolean;
    }) => void;
    onToolActivity: (toolName: string | null) => void;
    onVolume?: (volume: number, bands?: readonly number[]) => void;
    onError: (message: string) => void;
    onClosed: (reason?: string) => void;
  }): Promise<ActiveVoiceDriverHandle>;
  startWebRtcDictation(opts: {
    noiseProtection?: RealtimeSettingsValues["noiseProtection"];
    exchangeSdp: (sdpOffer: string) => Promise<{ sdpAnswer: string; callId: string | null }>;
    onReady: () => void;
    onDelta: (itemId: string, delta: string) => void;
    onCompleted: (itemId: string, text: string) => void;
    onVolume?: (volume: number, bands?: readonly number[]) => void;
    onError: (message: string) => void;
    onClosed: (reason?: string) => void;
  }): Promise<ActiveDictationDriverHandle>;
  startWsAudioBridge(opts: {
    mode: "voice" | "dictation";
    noiseProtection?: RealtimeSettingsValues["noiseProtection"];
    shouldSuppressUplink: () => boolean;
    onAudioChunkBase64: (audioBase64: string) => void;
    onVolume?: (volume: number, bands?: readonly number[]) => void;
    onError: (message: string) => void;
  }): Promise<WsAudioBridgeHandle>;
}

export interface ComposerWriter {
  readonly prompt: string;
  insertText(text: string): void;
  setPrompt?(text: string): void;
  focus?(): Promise<void>;
}

export type RpcInvoker = PluginClientContext["rpc"];

export type SubscriptionInvoker = PluginClientContext["subscribe"];

const MAX_TRANSCRIPT_ITEMS = 100;

function randomSessionId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function formatWebRtcAnnouncement(event: VoiceAgentEvent): string {
  if (event.type === "agent_finished") {
    return `[Paseo Agent Update] Agent "${event.agentTitle}" (${event.agentId}) finished its turn. Summary: ${event.summary}. Briefly tell the user aloud what finished.`;
  }
  if (event.type === "agent_error") {
    return `[Paseo Agent Update] Agent "${event.agentTitle}" (${event.agentId}) encountered an error: ${event.summary}. Briefly notify the user aloud.`;
  }
  return `[Paseo Agent Update] Agent "${event.agentTitle}" (${event.agentId}) needs permission approval in Paseo UI: ${event.summary}. Briefly inform the user aloud.`;
}

export class VoiceController {
  private readonly listeners = new Set<() => void>();
  private readonly volumeListeners = new Set<(volume: number, bands?: readonly number[]) => void>();
  private settings: RealtimeSettingsValues = DEFAULT_REALTIME_SETTINGS;
  private snapshot: VoiceStoreSnapshot;
  private readonly trackedAgentIds = new Set<string>();
  private readonly activeVisibleAgent = new Map<string, { workspaceId: string; title?: string }>();
  private lastKnownTabAgent: { agentId: string; workspaceId: string; title?: string } | null = null;

  private activeCallDriver: ActiveVoiceDriverHandle | null = null;
  private activeDictationDriver: ActiveDictationDriverHandle | null = null;
  private activeWsBridge: WsAudioBridgeHandle | null = null;
  private activeSubscription: PluginSubscriptionHandle | null = null;
  private activeWatcherSub: PluginSubscriptionHandle | null = null;
  private activeWsSessionId: string | null = null;
  private releaseAudioOwner: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private voiceEndTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingVoiceEnd = false;
  private voiceEndArmedAt = 0;
  private hasAssistantInCurrentTurn = false;
  private pendingAnnouncements: VoiceAgentEvent[] = [];
  private disposed = false;
  private callAttemptId = 0;
  private dictationAttemptId = 0;
  private resolveDictationCommit: (() => void) | null = null;
  private dictationSegments: string[] = [];
  private dictationLiveDelta = "";
  private dictationTargetAgentId: string | null = null;

  constructor(
    private readonly deps: {
      hostId: string;
      driver: VoiceRuntimeDriver;
      coordinator: AudioCoordinator;
      rpc: RpcInvoker;
      subscribe: SubscriptionInvoker;
      getFocusedComposer: () => ComposerWriter | null;
      idleTimeoutScaleMs?: number;
    },
  ) {
    this.snapshot = {
      callStatus: "idle",
      dictationStatus: "idle",
      dictationStartedAt: null,
      dictationPreview: "",
      transport: this.settings.transport,
      muted: false,
      speakingState: "idle",
      focusedAgentId: null,
      focusedAgentTitle: null,
      focusMode: this.settings.defaultFocusMode,
      activeTool: null,
      transcript: [],
      liveCaption: null,
      lastNotice: null,
      disconnectNotice: null,
      error: null,
      isWebSupported: deps.driver.isSupported(),
      nativeTakeoverActive:
        this.settings.takeoverNativeVoiceMode || this.settings.takeoverNativeDictation,
    };
  }

  getSnapshot = (): VoiceStoreSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  subscribeVolume = (
    listener: (volume: number, bands?: readonly number[]) => void,
  ): (() => void) => {
    this.volumeListeners.add(listener);
    return () => {
      this.volumeListeners.delete(listener);
    };
  };

  private emitVolume(volume: number, bands?: readonly number[]) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0));
    for (const listener of this.volumeListeners) {
      try {
        listener(clamped, bands);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  private update(patch: Partial<VoiceStoreSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // isolate subscriber errors
      }
    }
  }

  registerVisibleAgentTab(agentId: string, workspaceId: string, title?: string): () => void {
    this.activeVisibleAgent.set(agentId, { workspaceId, title });
    this.lastKnownTabAgent = { agentId, workspaceId, title };
    return () => {
      this.activeVisibleAgent.delete(agentId);
    };
  }

  getLatestTabTarget(): { agentId?: string; workspaceId?: string; title?: string } {
    if (this.lastKnownTabAgent && this.activeVisibleAgent.has(this.lastKnownTabAgent.agentId)) {
      return this.lastKnownTabAgent;
    }
    const first = this.activeVisibleAgent.entries().next().value;
    if (first) {
      return { agentId: first[0], workspaceId: first[1].workspaceId, title: first[1].title };
    }
    return {};
  }

  syncSettings(next: RealtimeSettingsValues) {
    this.settings = next;
    const nativeTakeoverActive = next.takeoverNativeVoiceMode || next.takeoverNativeDictation;
    if (this.snapshot.callStatus === "idle") {
      if (
        this.snapshot.transport !== next.transport ||
        this.snapshot.focusMode !== next.defaultFocusMode ||
        this.snapshot.nativeTakeoverActive !== nativeTakeoverActive
      ) {
        this.update({
          transport: next.transport,
          focusMode: next.defaultFocusMode,
          nativeTakeoverActive,
        });
      }
    } else {
      if (this.snapshot.nativeTakeoverActive !== nativeTakeoverActive) {
        this.update({ nativeTakeoverActive });
      }
      this.resetIdleTimer();
    }
  }

  getSettings(): RealtimeSettingsValues {
    return this.settings;
  }

  private clearIdleTimer() {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private clearVoiceEndTimer() {
    this.pendingVoiceEnd = false;
    this.voiceEndArmedAt = 0;
    if (this.voiceEndTimer !== null) {
      clearTimeout(this.voiceEndTimer);
      this.voiceEndTimer = null;
    }
  }

  private scheduleVoiceEnd() {
    this.clearVoiceEndTimer();
    this.pendingVoiceEnd = true;
    this.voiceEndArmedAt = Date.now();
    // Hard cap so the UI always closes promptly even if the model keeps speaking or stalls.
    this.voiceEndTimer = setTimeout(() => {
      this.voiceEndTimer = null;
      if (this.pendingVoiceEnd && this.snapshot.callStatus !== "idle") {
        this.pendingVoiceEnd = false;
        void this.stopCall();
      }
    }, 2500);
  }

  private maybeFinishPendingVoiceEnd(speakingState: VoiceSpeakingState) {
    if (!this.pendingVoiceEnd || speakingState !== "idle") return;
    if (Date.now() - this.voiceEndArmedAt < 120) return;
    if (this.voiceEndTimer !== null) {
      clearTimeout(this.voiceEndTimer);
    }
    this.voiceEndTimer = setTimeout(() => {
      this.voiceEndTimer = null;
      if (this.pendingVoiceEnd && this.snapshot.callStatus !== "idle") {
        this.pendingVoiceEnd = false;
        void this.stopCall();
      }
    }, 180);
  }

  private resetIdleTimer() {
    this.clearIdleTimer();
    if (this.snapshot.callStatus !== "connected") return;
    const minutes = this.settings.idleTimeoutMinutes;
    if (!minutes || minutes <= 0) return;
    const scaleMs = this.deps.idleTimeoutScaleMs ?? 60_000;
    this.idleTimer = setTimeout(() => {
      if (this.snapshot.callStatus === "connected") {
        void this.stopCall(`Disconnected after ${minutes}m idle timeout.`);
      }
    }, minutes * scaleMs);
  }

  private pushTranscript(ev: {
    role: "user" | "assistant" | "tool" | "system";
    itemId: string;
    delta?: string;
    text?: string;
    done: boolean;
  }) {
    const prev = this.snapshot.transcript;
    const idx = prev.findIndex((item) => item.itemId === ev.itemId && item.role === ev.role);
    let next: TranscriptEntry[];
    let mergedText: string;
    if (idx >= 0) {
      const existing = prev[idx];
      mergedText =
        ev.text !== undefined ? ev.text : `${existing.text}${ev.delta ?? ""}`;
      next = prev.slice();
      next[idx] = {
        ...existing,
        text: mergedText,
        done: ev.done,
      };
    } else {
      mergedText = ev.text ?? ev.delta ?? "";
      if (!mergedText) return;
      next = [
        ...prev,
        {
          itemId: ev.itemId,
          role: ev.role,
          text: mergedText,
          done: ev.done,
          timestamp: Date.now(),
        },
      ];
      if (next.length > MAX_TRANSCRIPT_ITEMS) {
        next = next.slice(next.length - MAX_TRANSCRIPT_ITEMS);
      }
    }

    let nextLiveCaption = this.snapshot.liveCaption;
    if (ev.role === "assistant") {
      this.hasAssistantInCurrentTurn = true;
      nextLiveCaption = { role: "assistant", itemId: ev.itemId, text: mergedText };
    } else if (ev.role === "user" || ev.role === "system") {
      if (!this.hasAssistantInCurrentTurn && this.snapshot.speakingState !== "speaking") {
        nextLiveCaption = { role: ev.role, itemId: ev.itemId, text: mergedText };
      }
    }

    this.update({ transcript: next, liveCaption: nextLiveCaption });
    this.resetIdleTimer();
  }

  private flushPendingAnnouncements() {
    if (
      this.snapshot.callStatus !== "connected" ||
      this.snapshot.speakingState !== "idle" ||
      !this.activeCallDriver ||
      this.pendingAnnouncements.length === 0
    ) {
      return;
    }
    const batch = this.pendingAnnouncements.splice(0, this.pendingAnnouncements.length);
    const text = batch.map(formatWebRtcAnnouncement).join("\n");
    this.activeCallDriver.sendText(text);
    this.resetIdleTimer();
  }

  private restartWebRtcWatcher() {
    if (this.activeWatcherSub) {
      try {
        this.activeWatcherSub();
      } catch {
        // ignore
      }
      this.activeWatcherSub = null;
    }
    if (
      this.snapshot.callStatus !== "connected" ||
      this.snapshot.transport !== "webrtc" ||
      !this.settings.autoAnnounce
    ) {
      return;
    }
    this.activeWatcherSub = this.deps.subscribe(
      watchEventsSub,
      {
        focusedAgentId: this.snapshot.focusedAgentId ?? undefined,
        trackedAgentIds: Array.from(this.trackedAgentIds),
        focusMode: this.snapshot.focusMode,
      },
      (event) => {
        this.update({ lastNotice: `${event.agentTitle}: ${event.summary}` });
        this.pushTranscript({
          role: "system",
          itemId: `notice_${event.eventKey}`,
          text: `${event.agentTitle}: ${event.summary}`,
          done: true,
        });
        this.pendingAnnouncements.push(event);
        this.flushPendingAnnouncements();
      },
    );
  }

  async startCall(opts: {
    focusedAgentId?: string;
    focusedAgentTitle?: string;
    workspaceId?: string;
    focusMode?: FocusMode;
  } = {}): Promise<void> {
    if (this.disposed) return;
    if (!this.deps.driver.isSupported()) {
      this.update({
        callStatus: "error",
        error: "Realtime Voice requires Paseo Desktop or Web.",
      });
      return;
    }
    if (this.snapshot.callStatus === "connecting" || this.snapshot.callStatus === "connected") {
      return;
    }

    const attempt = ++this.callAttemptId;
    const focusMode = opts.focusMode ?? this.settings.defaultFocusMode;
    const focusedAgentId = opts.focusedAgentId ?? null;
    const transport = this.settings.transport;

    this.hasAssistantInCurrentTurn = false;
    // Flip to "connecting" synchronously before any await so rapid clicks cannot re-enter.
    this.update({
      callStatus: "connecting",
      transport,
      muted: false,
      speakingState: "idle",
      focusedAgentId,
      focusedAgentTitle: opts.focusedAgentTitle ?? null,
      focusMode,
      activeTool: null,
      liveCaption: null,
      error: null,
      lastNotice: null,
      disconnectNotice: null,
    });

    const isStale = () => this.disposed || this.callAttemptId !== attempt;

    if (this.snapshot.dictationStatus !== "idle") {
      await this.stopDictation();
      if (isStale()) return;
    }

    const releaseOwner = await this.deps.coordinator.claim(this.deps.hostId, {
      stop: async () => {
        await this.stopCall("Switched voice session to another host.");
        await this.stopDictation();
      },
      toggleMute: () => this.toggleMute(),
      toggleCall: async () => {
        await this.stopCall();
      },
    });
    if (isStale()) {
      releaseOwner();
      return;
    }
    this.releaseAudioOwner = releaseOwner;

    this.trackedAgentIds.clear();
    if (focusedAgentId) this.trackedAgentIds.add(focusedAgentId);
    this.pendingAnnouncements = [];

    try {
      if (transport === "webrtc") {
        const handle = await this.deps.driver.startWebRtcVoice({
          noiseProtection: this.settings.noiseProtection,
          exchangeSdp: async (sdpOffer) =>
            this.deps.rpc(webrtcConnectRpc, {
              sdpOffer,
              focusedAgentId: focusedAgentId ?? undefined,
              workspaceId: opts.workspaceId,
            }),
          executeTool: async ({ callId, name, argumentsJson }) => {
            if (isStale()) return JSON.stringify({ ok: false, error: "Call closed" });
            const label = formatToolActivityLabel(name);
            if (label) {
              this.pushTranscript({
                role: "tool",
                itemId: `tool_${callId}`,
                text: label,
                done: false,
              });
            }
            const result = await this.deps.rpc(executeToolRpc, {
              callId,
              name,
              argumentsJson,
              focusedAgentId: this.snapshot.focusedAgentId ?? undefined,
            });
            if (isStale()) return result.outputJson;
            let watcherChanged = false;
            if (result.trackedAgentId && !this.trackedAgentIds.has(result.trackedAgentId)) {
              this.trackedAgentIds.add(result.trackedAgentId);
              watcherChanged = true;
            }
            if (result.newFocusedAgentId) {
              this.trackedAgentIds.add(result.newFocusedAgentId);
              this.update({
                focusedAgentId: result.newFocusedAgentId,
                focusedAgentTitle: result.newFocusedAgentTitle ?? result.newFocusedAgentId,
              });
              watcherChanged = true;
            }
            if (watcherChanged) this.restartWebRtcWatcher();
            if (result.endVoiceSession) {
              this.scheduleVoiceEnd();
            }
            if (label) {
              this.pushTranscript({
                role: "tool",
                itemId: `tool_${callId}`,
                text: label.replace(/\.{3}$/, " ✓"),
                done: true,
              });
            }
            return result.outputJson;
          },
          onReady: (title) => {
            if (isStale()) return;
            this.update({
              callStatus: "connected",
              focusedAgentTitle: title ?? this.snapshot.focusedAgentTitle,
            });
            this.resetIdleTimer();
            this.restartWebRtcWatcher();
          },
          onSpeakingState: (speakingState) => {
            if (isStale()) return;
            if (speakingState === "listening") {
              this.hasAssistantInCurrentTurn = false;
            }
            this.update({ speakingState });
            this.resetIdleTimer();
            if (speakingState === "idle") {
              if (this.pendingVoiceEnd) {
                this.maybeFinishPendingVoiceEnd(speakingState);
              } else {
                this.flushPendingAnnouncements();
              }
            }
          },
          onTranscript: (ev) => {
            if (isStale()) return;
            this.pushTranscript(ev);
          },
          onToolActivity: (toolName) => {
            if (isStale()) return;
            this.update({ activeTool: toolName });
            this.resetIdleTimer();
          },
          onVolume: (v, bands) => {
            if (!isStale()) this.emitVolume(v, bands);
          },
          onError: (message) => {
            if (isStale()) return;
            this.update({ error: message });
          },
          onClosed: (reason) => {
            if (isStale()) return;
            void this.stopCall(reason);
          },
        });
        if (isStale()) {
          await handle.close().catch(() => {});
          return;
        }
        this.activeCallDriver = handle;
      } else {
        const sessionId = randomSessionId("ws_voice");
        this.activeWsSessionId = sessionId;

        const bridge = await this.deps.driver.startWsAudioBridge({
          mode: "voice",
          noiseProtection: this.settings.noiseProtection,
          shouldSuppressUplink: () =>
            this.snapshot.muted ||
            (this.settings.wsHalfDuplexGuard && this.snapshot.speakingState === "speaking"),
          onAudioChunkBase64: (audioBase64) => {
            if (isStale() || this.activeWsSessionId !== sessionId) return;
            void this.deps.rpc(wsSendAudioRpc, { sessionId, audioBase64 }).catch(() => {});
          },
          onVolume: (v, bands) => {
            if (!isStale()) this.emitVolume(v, bands);
          },
          onError: (message) => {
            if (isStale()) return;
            this.update({ error: message });
          },
        });
        if (isStale()) {
          await bridge.close().catch(() => {});
          return;
        }
        this.activeWsBridge = bridge;

        const sub = this.deps.subscribe(
          wsSessionSub,
          {
            sessionId,
            focusedAgentId: focusedAgentId ?? undefined,
            workspaceId: opts.workspaceId,
            focusMode,
          },
          (event) => {
            if (isStale()) return;
            switch (event.type) {
              case "ready":
                this.update({
                  callStatus: "connected",
                  focusedAgentTitle: event.focusedAgentTitle ?? this.snapshot.focusedAgentTitle,
                });
                this.resetIdleTimer();
                break;
              case "state":
                if (event.speakingState === "listening") {
                  this.hasAssistantInCurrentTurn = false;
                }
                this.update({ speakingState: event.speakingState });
                bridge.setAssistantSpeaking(event.speakingState === "speaking");
                this.resetIdleTimer();
                this.maybeFinishPendingVoiceEnd(event.speakingState);
                break;
              case "end_session":
                this.scheduleVoiceEnd();
                break;
              case "audio":
                bridge.enqueuePcm16Base64(event.pcm16Base64);
                this.resetIdleTimer();
                break;
              case "barge_in":
                bridge.flushPlayback();
                this.resetIdleTimer();
                break;
              case "transcript":
                this.pushTranscript({
                  role: event.role,
                  itemId: event.itemId,
                  delta: event.delta,
                  text: event.text,
                  done: event.done,
                });
                break;
              case "tool_event":
                this.update({
                  activeTool: event.phase === "started" ? event.name : null,
                });
                this.pushTranscript({
                  role: "tool",
                  itemId: `tool_${event.callId}`,
                  text: event.summary,
                  done: event.phase === "finished",
                });
                break;
              case "focus_changed":
                this.trackedAgentIds.add(event.agentId);
                this.update({
                  focusedAgentId: event.agentId,
                  focusedAgentTitle: event.agentTitle,
                });
                break;
              case "notice":
                this.update({ lastNotice: event.message });
                this.pushTranscript({
                  role: "system",
                  itemId: `sys_${Date.now()}`,
                  text: event.message,
                  done: true,
                });
                break;
              case "error":
                this.update({ error: event.message });
                break;
              case "closed":
                void this.stopCall(event.reason);
                break;
            }
          },
          {
            onClosed: (closed) => {
              if (isStale()) return;
              void this.stopCall(closed.error?.message);
            },
          },
        );
        if (isStale()) {
          await sub.release().catch(() => sub());
          return;
        }
        this.activeSubscription = sub;
        await sub.ready;
        if (isStale()) {
          await this.teardownCallResources();
          return;
        }
      }
    } catch (error) {
      if (isStale()) return;
      const message = error instanceof Error ? error.message : String(error);
      await this.teardownCallResources();
      this.update({
        callStatus: "error",
        speakingState: "idle",
        activeTool: null,
        error: message,
      });
    }
  }

  private async teardownCallResources() {
    this.clearIdleTimer();
    this.clearVoiceEndTimer();
    this.pendingAnnouncements = [];

    if (this.activeWatcherSub) {
      const watcher = this.activeWatcherSub;
      this.activeWatcherSub = null;
      try {
        watcher();
      } catch {
        // ignore
      }
    }

    if (this.activeCallDriver) {
      const driver = this.activeCallDriver;
      this.activeCallDriver = null;
      await driver.close().catch(() => {});
    }

    if (this.activeWsSessionId) {
      const sid = this.activeWsSessionId;
      this.activeWsSessionId = null;
      await this.deps
        .rpc(wsControlRpc, { sessionId: sid, command: { action: "close" } })
        .catch(() => {});
    }

    if (this.activeSubscription) {
      const sub = this.activeSubscription;
      this.activeSubscription = null;
      await sub.release().catch(() => {
        try {
          sub();
        } catch {
          // ignore
        }
      });
    }

    if (this.activeWsBridge) {
      const bridge = this.activeWsBridge;
      this.activeWsBridge = null;
      await bridge.close().catch(() => {});
    }

    if (this.releaseAudioOwner && this.snapshot.dictationStatus === "idle") {
      const release = this.releaseAudioOwner;
      this.releaseAudioOwner = null;
      release();
    }
  }

  async stopCall(notice?: string): Promise<void> {
    this.callAttemptId += 1;
    if (
      this.snapshot.callStatus === "idle" &&
      !this.activeCallDriver &&
      !this.activeWsBridge &&
      !this.activeSubscription &&
      !this.releaseAudioOwner
    ) {
      return;
    }
    await this.teardownCallResources();
    this.hasAssistantInCurrentTurn = false;
    this.update({
      callStatus: "idle",
      muted: false,
      speakingState: "idle",
      activeTool: null,
      liveCaption: null,
      disconnectNotice: notice ?? null,
      ...(notice ? { lastNotice: notice } : {}),
    });
  }

  async toggleCall(opts?: {
    focusedAgentId?: string;
    focusedAgentTitle?: string;
    workspaceId?: string;
  }): Promise<void> {
    if (this.snapshot.callStatus === "connected" || this.snapshot.callStatus === "connecting") {
      await this.stopCall();
    } else {
      await this.startCall(opts);
    }
  }

  toggleMute(): void {
    if (this.snapshot.callStatus !== "connected") return;
    const nextMuted = !this.snapshot.muted;
    this.activeCallDriver?.setMuted(nextMuted);
    this.activeWsBridge?.setMuted(nextMuted);
    this.update({ muted: nextMuted });
    this.resetIdleTimer();
  }

  interrupt(): void {
    if (this.snapshot.callStatus !== "connected") return;
    if (this.activeCallDriver) {
      this.activeCallDriver.interrupt();
    } else if (this.activeWsSessionId) {
      this.activeWsBridge?.flushPlayback();
      void this.deps
        .rpc(wsControlRpc, {
          sessionId: this.activeWsSessionId,
          command: { action: "interrupt" },
        })
        .catch(() => {});
    }
    this.update({ speakingState: "idle" });
    this.resetIdleTimer();
  }

  setFocus(agentId: string | null, title?: string | null): void {
    if (agentId) this.trackedAgentIds.add(agentId);
    this.update({
      focusedAgentId: agentId,
      focusedAgentTitle: title ?? agentId,
    });
    if (this.snapshot.callStatus === "connected") {
      if (this.activeCallDriver && agentId) {
        this.activeCallDriver.sendContextNote(
          `[Paseo Context Update] The user switched focus to agent "${title ?? agentId}" (${agentId}). Call get_focused_agent_context if needed.`,
        );
        this.restartWebRtcWatcher();
      } else if (this.activeWsSessionId) {
        void this.deps
          .rpc(wsControlRpc, {
            sessionId: this.activeWsSessionId,
            command: { action: "update_focus", focusedAgentId: agentId },
          })
          .catch(() => {});
      }
      this.resetIdleTimer();
    }
  }

  setFocusMode(focusMode: FocusMode): void {
    this.update({ focusMode });
    if (this.snapshot.callStatus === "connected") {
      if (this.snapshot.transport === "webrtc") {
        this.restartWebRtcWatcher();
      } else if (this.activeWsSessionId) {
        void this.deps
          .rpc(wsControlRpc, {
            sessionId: this.activeWsSessionId,
            command: {
              action: "update_focus",
              focusedAgentId: this.snapshot.focusedAgentId,
              focusMode,
            },
          })
          .catch(() => {});
      }
    }
  }

  sendText(text: string): void {
    const trimmed = text.trim();
    if (!trimmed || this.snapshot.callStatus !== "connected") return;
    this.pushTranscript({
      role: "user",
      itemId: `typed_${Date.now()}`,
      text: trimmed,
      done: true,
    });
    if (this.activeCallDriver) {
      this.activeCallDriver.sendText(trimmed);
    } else if (this.activeWsSessionId) {
      void this.deps
        .rpc(wsControlRpc, {
          sessionId: this.activeWsSessionId,
          command: { action: "send_text", text: trimmed },
        })
        .catch(() => {});
    }
    this.resetIdleTimer();
  }

  private joinDictationText(parts: readonly string[], liveDelta: string): string {
    const pieces = [...parts.map((p) => p.trim()).filter(Boolean)];
    const tail = liveDelta.trim();
    if (tail) pieces.push(tail);
    let result = "";
    for (const piece of pieces) {
      if (!result) {
        result = piece;
      } else {
        const lastChar = result[result.length - 1];
        const firstChar = piece[0];
        const needsSpace = /[A-Za-z0-9]/.test(lastChar) && /[A-Za-z0-9]/.test(firstChar);
        result += needsSpace ? ` ${piece}` : piece;
      }
    }
    return result;
  }

  private refreshDictationPreview() {
    const preview = this.joinDictationText(this.dictationSegments, this.dictationLiveDelta);
    this.update({ dictationPreview: preview.slice(-240) });
  }

  private joinPromptWithDictation(existingPrompt: string, dictated: string): string {
    if (!existingPrompt) return dictated;
    if (/\s$/.test(existingPrompt)) return `${existingPrompt}${dictated}`;
    const lastChar = existingPrompt[existingPrompt.length - 1];
    const firstChar = dictated[0];
    const isCjkBoth =
      /[\u4e00-\u9fff\u3040-\u30ff]/.test(lastChar) &&
      /[\u4e00-\u9fff\u3040-\u30ff]/.test(firstChar);
    return isCjkBoth ? `${existingPrompt}${dictated}` : `${existingPrompt} ${dictated}`;
  }

  private async deliverDictatedText(text: string, send: boolean): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    const composer = this.deps.getFocusedComposer();

    if (send && this.dictationTargetAgentId) {
      const combined = this.joinPromptWithDictation(composer?.prompt ?? "", trimmed);
      try {
        await this.deps.rpc(sendComposerPromptRpc, {
          agentId: this.dictationTargetAgentId,
          prompt: combined,
        });
        composer?.setPrompt?.("");
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.update({ error: `Failed to send message: ${message}` });
      }
    }

    if (!composer) {
      this.update({ lastNotice: `Dictated: ${trimmed}` });
      return;
    }
    const existing = composer.prompt;
    const joined = this.joinPromptWithDictation(existing, trimmed);
    const toInsert = joined.slice(existing.length);
    composer.insertText(toInsert);
    await composer.focus?.().catch(() => {});
  }

  async startDictation(opts?: { agentId?: string }): Promise<void> {
    if (this.disposed) return;
    if (!this.deps.driver.isSupported()) {
      this.update({
        dictationStatus: "error",
        error: "Realtime Dictation requires Paseo Desktop or Web.",
      });
      return;
    }
    if (
      this.snapshot.dictationStatus === "connecting" ||
      this.snapshot.dictationStatus === "listening" ||
      this.snapshot.dictationStatus === "committing"
    ) {
      return;
    }

    const attempt = ++this.dictationAttemptId;
    this.dictationSegments = [];
    this.dictationLiveDelta = "";
    this.dictationTargetAgentId = opts?.agentId ?? this.getLatestTabTarget().agentId ?? null;
    this.update({
      dictationStatus: "connecting",
      dictationStartedAt: null,
      dictationPreview: "",
      disconnectNotice: null,
      error: null,
    });
    const isStale = () => this.disposed || this.dictationAttemptId !== attempt;

    if (this.snapshot.callStatus !== "idle") {
      await this.stopCall();
      if (isStale()) return;
    }

    const releaseOwner = await this.deps.coordinator.claim(this.deps.hostId, {
      stop: async () => {
        await this.cancelDictation();
      },
      toggleMute: () => {},
      toggleCall: async () => {
        await this.cancelDictation();
      },
    });
    if (isStale()) {
      releaseOwner();
      return;
    }
    this.releaseAudioOwner = releaseOwner;

    try {
      if (this.settings.transport === "webrtc") {
        const handle = await this.deps.driver.startWebRtcDictation({
          noiseProtection: this.settings.noiseProtection,
          exchangeSdp: async (sdpOffer) =>
            this.deps.rpc(webrtcDictationConnectRpc, { sdpOffer }),
          onReady: () => {
            if (isStale()) return;
            this.update({ dictationStatus: "listening", dictationStartedAt: Date.now() });
          },
          onDelta: (_itemId, delta) => {
            if (isStale()) return;
            this.dictationLiveDelta += delta;
            this.refreshDictationPreview();
          },
          onCompleted: (_itemId, text) => {
            if (this.disposed) return;
            const trimmed = text.trim();
            if (trimmed) this.dictationSegments.push(trimmed);
            this.dictationLiveDelta = "";
            this.refreshDictationPreview();
          },
          onVolume: (v, bands) => {
            if (!isStale()) this.emitVolume(v, bands);
          },
          onError: (message) => {
            if (isStale()) return;
            this.update({ dictationStatus: "error", error: message });
          },
          onClosed: () => {
            if (isStale()) return;
            void this.cancelDictation();
          },
        });
        if (isStale()) {
          await handle.close().catch(() => {});
          return;
        }
        this.activeDictationDriver = handle;
      } else {
        const sessionId = randomSessionId("ws_dict");
        this.activeWsSessionId = sessionId;

        const bridge = await this.deps.driver.startWsAudioBridge({
          mode: "dictation",
          noiseProtection: this.settings.noiseProtection,
          shouldSuppressUplink: () => false,
          onAudioChunkBase64: (audioBase64) => {
            if (isStale() || this.activeWsSessionId !== sessionId) return;
            void this.deps.rpc(wsSendAudioRpc, { sessionId, audioBase64 }).catch(() => {});
          },
          onVolume: (v, bands) => {
            if (!isStale()) this.emitVolume(v, bands);
          },
          onError: (message) => {
            if (isStale()) return;
            this.update({ dictationStatus: "error", error: message });
          },
        });
        if (isStale()) {
          await bridge.close().catch(() => {});
          return;
        }
        this.activeWsBridge = bridge;

        const sub = this.deps.subscribe(
          wsDictationSessionSub,
          { sessionId },
          (event) => {
            if (event.type === "ready") {
              if (!isStale()) {
                this.update({ dictationStatus: "listening", dictationStartedAt: Date.now() });
              }
            } else if (event.type === "delta") {
              if (!isStale()) {
                this.dictationLiveDelta += event.delta;
                this.refreshDictationPreview();
              }
            } else if (event.type === "completed") {
              if (!this.disposed) {
                const trimmed = event.text.trim();
                if (trimmed) this.dictationSegments.push(trimmed);
                this.dictationLiveDelta = "";
                this.refreshDictationPreview();
              }
              this.resolveDictationCommit?.();
              this.resolveDictationCommit = null;
            } else if (event.type === "error") {
              if (!isStale()) this.update({ dictationStatus: "error", error: event.message });
              this.resolveDictationCommit?.();
              this.resolveDictationCommit = null;
            } else if (event.type === "closed") {
              this.resolveDictationCommit?.();
              this.resolveDictationCommit = null;
              if (!isStale()) void this.cancelDictation();
            }
          },
          {
            onClosed: () => {
              this.resolveDictationCommit?.();
              this.resolveDictationCommit = null;
              if (!isStale()) void this.cancelDictation();
            },
          },
        );
        if (isStale()) {
          await sub.release().catch(() => sub());
          return;
        }
        this.activeSubscription = sub;
        await sub.ready;
        if (isStale()) {
          await this.teardownCallResources();
          return;
        }
      }
    } catch (error) {
      if (isStale()) return;
      const message = error instanceof Error ? error.message : String(error);
      await this.cancelDictation();
      this.update({ dictationStatus: "error", error: message });
    }
  }

  async cancelDictation(): Promise<void> {
    this.dictationAttemptId += 1;
    this.resolveDictationCommit?.();
    this.resolveDictationCommit = null;
    this.dictationSegments = [];
    this.dictationLiveDelta = "";
    this.emitVolume(0);

    if (this.activeDictationDriver) {
      const driver = this.activeDictationDriver;
      this.activeDictationDriver = null;
      await driver.close().catch(() => {});
    }
    if (this.activeWsSessionId && this.activeWsSessionId.startsWith("ws_dict")) {
      await this.teardownCallResources();
    }
    if (this.releaseAudioOwner && this.snapshot.callStatus === "idle") {
      const release = this.releaseAudioOwner;
      this.releaseAudioOwner = null;
      release();
    }

    this.update({
      dictationStatus: "idle",
      dictationStartedAt: null,
      dictationPreview: "",
    });
  }

  async acceptDictation(opts: { send?: boolean } = {}): Promise<void> {
    this.dictationAttemptId += 1;
    if (
      this.snapshot.dictationStatus === "idle" &&
      !this.activeDictationDriver &&
      !(this.activeWsSessionId && this.activeWsSessionId.startsWith("ws_dict"))
    ) {
      return;
    }

    if (this.activeDictationDriver) {
      const driver = this.activeDictationDriver;
      this.activeDictationDriver = null;
      this.update({ dictationStatus: "committing" });
      await driver.commitAndClose().catch(async () => {
        await driver.close().catch(() => {});
      });
    } else if (this.activeWsSessionId && this.activeWsSessionId.startsWith("ws_dict")) {
      const sid = this.activeWsSessionId;
      this.update({ dictationStatus: "committing" });
      const completedOrTimedOut = new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (this.resolveDictationCommit === done) {
            this.resolveDictationCommit = null;
          }
          resolve();
        };
        const timer = setTimeout(done, 1800);
        this.resolveDictationCommit = done;
      });
      await this.deps
        .rpc(wsControlRpc, { sessionId: sid, command: { action: "commit" } })
        .catch(() => {
          this.resolveDictationCommit?.();
        });
      await completedOrTimedOut;
      await this.teardownCallResources();
    }

    const finalText = this.joinDictationText(this.dictationSegments, this.dictationLiveDelta);
    this.dictationSegments = [];
    this.dictationLiveDelta = "";
    this.emitVolume(0);

    if (this.releaseAudioOwner && this.snapshot.callStatus === "idle") {
      const release = this.releaseAudioOwner;
      this.releaseAudioOwner = null;
      release();
    }

    this.update({
      dictationStatus: "idle",
      dictationStartedAt: null,
      dictationPreview: "",
    });

    if (finalText) {
      await this.deliverDictatedText(finalText, Boolean(opts.send));
    }
  }

  async stopDictation(): Promise<void> {
    await this.acceptDictation({ send: false });
  }

  async toggleDictation(opts?: { agentId?: string }): Promise<void> {
    if (this.snapshot.dictationStatus === "listening" || this.snapshot.dictationStatus === "connecting") {
      await this.acceptDictation({ send: false });
    } else {
      await this.startDictation(opts);
    }
  }

  clearError(): void {
    this.update({
      error: null,
      disconnectNotice: null,
      ...(this.snapshot.callStatus === "error" ? { callStatus: "idle" } : {}),
      ...(this.snapshot.dictationStatus === "error" ? { dictationStatus: "idle" } : {}),
    });
  }

  clearTranscript(): void {
    this.hasAssistantInCurrentTurn = false;
    this.update({
      transcript: [],
      liveCaption: null,
      lastNotice: null,
      disconnectNotice: null,
      error: null,
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.cancelDictation();
    await this.stopCall();
    this.listeners.clear();
    this.volumeListeners.clear();
  }
}
