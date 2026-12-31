import { Platform } from "react-native";
import { classifyNativeButtonLabel } from "../shared/native-labels";
import { decodePcm16Base64, downsampleFloat32ToInt16, encodePcm16Base64 } from "./pcm";
import type {
  ActiveDictationDriverHandle,
  ActiveVoiceDriverHandle,
  VoiceRuntimeDriver,
  WsAudioBridgeHandle,
} from "./voice-store";

// This plugin typechecks without the DOM library. Declare only the minimal browser surface used here.
interface MinimalMediaStreamTrack {
  enabled: boolean;
  stop(): void;
}
interface MinimalMediaStream {
  getTracks(): MinimalMediaStreamTrack[];
  getAudioTracks(): MinimalMediaStreamTrack[];
}
interface MinimalDataChannel {
  readyState: string;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: (() => void) | null;
  send(data: string): void;
  close(): void;
}
interface MinimalPeerConnection {
  iceGatheringState: string;
  connectionState: string;
  localDescription: { sdp: string; type: string } | null;
  ontrack: ((ev: { streams: MinimalMediaStream[] }) => void) | null;
  onicegatheringstatechange: (() => void) | null;
  onconnectionstatechange: (() => void) | null;
  onicecandidate: ((ev: { candidate: unknown }) => void) | null;
  addTrack(track: MinimalMediaStreamTrack, stream: MinimalMediaStream): void;
  createDataChannel(label: string): MinimalDataChannel;
  createOffer(): Promise<{ sdp: string; type: string }>;
  createAnswer(): Promise<{ sdp: string; type: string }>;
  setLocalDescription(desc: { sdp: string; type: string }): Promise<void>;
  setRemoteDescription(desc: { sdp: string; type: string }): Promise<void>;
  addIceCandidate(candidate: unknown): Promise<void>;
  close(): void;
}
interface MinimalAudioElement {
  autoplay: boolean;
  srcObject: MinimalMediaStream | null;
  play(): Promise<void>;
  pause(): void;
  remove(): void;
  style: { display: string };
}
interface MinimalDomElement {
  getAttribute(name: string): string | null;
  closest(selector: string): MinimalDomElement | null;
}
interface MinimalDomEvent {
  target: unknown;
  key?: string;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

declare const navigator:
  | {
      mediaDevices?: {
        getUserMedia(constraints: Record<string, unknown>): Promise<MinimalMediaStream>;
      };
    }
  | undefined;
declare const document:
  | {
      body?: { appendChild(el: unknown): void };
      createElement(tag: string): MinimalAudioElement;
      addEventListener(
        type: string,
        listener: (ev: MinimalDomEvent) => void,
        options?: { capture?: boolean },
      ): void;
      removeEventListener(
        type: string,
        listener: (ev: MinimalDomEvent) => void,
        options?: { capture?: boolean },
      ): void;
    }
  | undefined;
declare const RTCPeerConnection: (new (config?: Record<string, unknown>) => MinimalPeerConnection) | undefined;
declare const AudioContext: (new (opts?: { sampleRate?: number }) => any) | undefined;
declare const AudioWorkletNode: (new (ctx: any, name: string) => any) | undefined;

const WORKLET_PROCESSOR_CODE = `
class PaseoPcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      const copy = new Float32Array(input[0].length);
      copy.set(input[0]);
      this.port.postMessage(copy.buffer, [copy.buffer]);
    }
    return true;
  }
}
registerProcessor("paseo-pcm-capture", PaseoPcmCaptureProcessor);
`;

export function isWebAudioSupported(): boolean {
  if (Platform.OS !== "web") return false;
  return Boolean(
    typeof navigator !== "undefined" &&
      navigator?.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === "function" &&
      typeof RTCPeerConnection !== "undefined",
  );
}

async function waitForIceGathering(pc: MinimalPeerConnection, timeoutMs = 2000): Promise<void> {
  if (pc.iceGatheringState === "complete") return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pc.onicegatheringstatechange = null;
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
  });
}

function attachHiddenAudioElement(stream: MinimalMediaStream): MinimalAudioElement | null {
  if (typeof document === "undefined" || !document) return null;
  const el = document.createElement("audio");
  el.autoplay = true;
  el.style.display = "none";
  el.srcObject = stream;
  document.body?.appendChild(el);
  void el.play().catch(() => {});
  return el;
}

function stopMediaStream(stream: MinimalMediaStream | null) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore
    }
  }
}

async function createLoopbackAecSink(
  stream: MinimalMediaStream,
): Promise<{ audioEl: MinimalAudioElement | null; close: () => void } | null> {
  if (typeof RTCPeerConnection === "undefined") return null;
  let senderPc: MinimalPeerConnection | null = null;
  let receiverPc: MinimalPeerConnection | null = null;
  let audioEl: MinimalAudioElement | null = null;
  try {
    senderPc = new RTCPeerConnection();
    receiverPc = new RTCPeerConnection();

    senderPc.onicecandidate = (ev) => {
      if (ev.candidate) void receiverPc?.addIceCandidate(ev.candidate).catch(() => {});
    };
    receiverPc.onicecandidate = (ev) => {
      if (ev.candidate) void senderPc?.addIceCandidate(ev.candidate).catch(() => {});
    };

    receiverPc.ontrack = (ev) => {
      if (ev.streams[0]) {
        audioEl = attachHiddenAudioElement(ev.streams[0]);
      }
    };

    for (const track of stream.getAudioTracks()) {
      senderPc.addTrack(track, stream);
    }

    const offer = await senderPc.createOffer();
    await senderPc.setLocalDescription(offer);
    await receiverPc.setRemoteDescription(offer);
    const answer = await receiverPc.createAnswer();
    await receiverPc.setLocalDescription(answer);
    await senderPc.setRemoteDescription(answer);

    return {
      audioEl,
      close: () => {
        try {
          audioEl?.pause();
          audioEl?.remove();
        } catch {
          // ignore
        }
        try {
          senderPc?.close();
        } catch {
          // ignore
        }
        try {
          receiverPc?.close();
        } catch {
          // ignore
        }
      },
    };
  } catch {
    try {
      senderPc?.close();
      receiverPc?.close();
    } catch {
      // ignore
    }
    return null;
  }
}

export function createWebVoiceRuntimeDriver(): VoiceRuntimeDriver {
  return {
    isSupported: isWebAudioSupported,

    async startWebRtcVoice(opts): Promise<ActiveVoiceDriverHandle> {
      if (!isWebAudioSupported() || !navigator?.mediaDevices || !RTCPeerConnection) {
        throw new Error("WebRTC audio is only available on Paseo Desktop or Web.");
      }

      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      const pc = new RTCPeerConnection();
      let remoteAudioEl: MinimalAudioElement | null = null;
      let closed = false;

      const close = async () => {
        if (closed) return;
        closed = true;
        try {
          dc.close();
        } catch {
          // ignore
        }
        try {
          pc.close();
        } catch {
          // ignore
        }
        try {
          remoteAudioEl?.pause();
          remoteAudioEl?.remove();
        } catch {
          // ignore
        }
        stopMediaStream(micStream);
      };

      for (const track of micStream.getAudioTracks()) {
        pc.addTrack(track, micStream);
      }

      pc.ontrack = (ev) => {
        if (ev.streams[0]) {
          remoteAudioEl?.remove();
          remoteAudioEl = attachHiddenAudioElement(ev.streams[0]);
        }
      };

      const dc = pc.createDataChannel("oai-events");
      const sendDc = (payload: Record<string, unknown>) => {
        if (closed || dc.readyState !== "open") return;
        dc.send(JSON.stringify(payload));
      };

      let focusedTitleFromSdp: string | null = null;
      let readyFired = false;
      let audioOutputActive = false;
      let pendingToolCalls = 0;
      let pendingToolResponseCreate = false;
      const fireReady = () => {
        if (readyFired || closed) return;
        readyFired = true;
        opts.onReady(focusedTitleFromSdp);
      };

      dc.onopen = () => {
        fireReady();
      };

      dc.onmessage = (ev) => {
        if (closed || typeof ev.data !== "string") return;
        let msg: Record<string, any>;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        const type = String(msg.type ?? "");
        if (type === "input_audio_buffer.speech_started") {
          audioOutputActive = false;
          opts.onSpeakingState("listening");
        } else if (type === "input_audio_buffer.speech_stopped" || type === "response.created") {
          opts.onSpeakingState("thinking");
        } else if (type === "output_audio_buffer.started") {
          audioOutputActive = true;
          opts.onSpeakingState("speaking");
        } else if (type === "response.output_audio.delta" || type === "response.audio.delta") {
          opts.onSpeakingState("speaking");
        } else if (
          type === "output_audio_buffer.stopped" ||
          type === "output_audio_buffer.cleared"
        ) {
          audioOutputActive = false;
          if (pendingToolCalls === 0) {
            opts.onSpeakingState("idle");
          }
        } else if (type === "response.done") {
          if (!audioOutputActive && pendingToolCalls === 0) {
            opts.onSpeakingState("idle");
          }
        } else if (
          type === "response.output_audio_transcript.delta" ||
          type === "response.audio_transcript.delta"
        ) {
          if (typeof msg.delta === "string") {
            opts.onTranscript({
              role: "assistant",
              itemId: String(msg.item_id ?? msg.response_id ?? "assistant"),
              delta: msg.delta,
              done: false,
            });
          }
        } else if (
          type === "response.output_audio_transcript.done" ||
          type === "response.audio_transcript.done"
        ) {
          if (typeof msg.transcript === "string") {
            opts.onTranscript({
              role: "assistant",
              itemId: String(msg.item_id ?? msg.response_id ?? "assistant"),
              text: msg.transcript,
              done: true,
            });
          }
        } else if (type === "conversation.item.input_audio_transcription.completed") {
          const text = typeof msg.transcript === "string" ? msg.transcript.trim() : "";
          if (text) {
            opts.onTranscript({
              role: "user",
              itemId: String(msg.item_id ?? `user_${Date.now()}`),
              text,
              done: true,
            });
          }
        } else if (type === "response.function_call_arguments.done") {
          const callId = String(msg.call_id ?? `call_${Date.now()}`);
          const name = String(msg.name ?? "");
          const argumentsJson = typeof msg.arguments === "string" ? msg.arguments : "{}";
          pendingToolCalls += 1;
          pendingToolResponseCreate = true;
          opts.onToolActivity(name);

          const submitOutput = (outputJson: string) => {
            pendingToolCalls = Math.max(0, pendingToolCalls - 1);
            if (closed) return;
            if (pendingToolCalls === 0) {
              opts.onToolActivity(null);
            }
            sendDc({
              type: "conversation.item.create",
              item: {
                type: "function_call_output",
                call_id: callId,
                output: outputJson,
              },
            });
            if (pendingToolCalls === 0 && pendingToolResponseCreate) {
              pendingToolResponseCreate = false;
              sendDc({ type: "response.create" });
            }
          };

          void opts
            .executeTool({ callId, name, argumentsJson })
            .then((outputJson) => {
              submitOutput(outputJson);
            })
            .catch((err) => {
              const errMsg = err instanceof Error ? err.message : String(err);
              submitOutput(JSON.stringify({ ok: false, error: errMsg }));
            });
        } else if (type === "error") {
          const errCode = typeof msg.error?.code === "string" ? msg.error.code : "";
          const message =
            typeof msg.error?.message === "string" ? msg.error.message : "Realtime API error";
          opts.onError(message);
          if (errCode !== "conversation_already_has_active_response") {
            audioOutputActive = false;
            if (pendingToolCalls === 0) {
              opts.onSpeakingState("idle");
            }
          }
        }
      };

      pc.onconnectionstatechange = () => {
        if (closed) return;
        const state = pc.connectionState;
        if (state === "connected") {
          fireReady();
        } else if (state === "failed" || state === "closed") {
          opts.onClosed("WebRTC connection ended.");
        } else if (state === "disconnected") {
          setTimeout(() => {
            if (!closed && (pc.connectionState === "disconnected" || pc.connectionState === "failed")) {
              opts.onClosed("WebRTC connection lost (network or sleep).");
            }
          }, 3000);
        }
      };

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIceGathering(pc, 2000);
        const sdpOffer = pc.localDescription?.sdp ?? offer.sdp;
        const exchanged = await opts.exchangeSdp(sdpOffer);
        focusedTitleFromSdp = exchanged.focusedAgentTitle;
        await pc.setRemoteDescription({ type: "answer", sdp: exchanged.sdpAnswer });
      } catch (err) {
        await close();
        throw err;
      }

      return {
        setMuted(muted: boolean) {
          for (const track of micStream.getAudioTracks()) {
            track.enabled = !muted;
          }
        },
        interrupt() {
          audioOutputActive = false;
          sendDc({ type: "response.cancel" });
          sendDc({ type: "output_audio_buffer.clear" });
        },
        sendText(text: string) {
          sendDc({
            type: "conversation.item.create",
            item: {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text }],
            },
          });
          sendDc({ type: "response.create" });
        },
        sendContextNote(text: string) {
          sendDc({
            type: "conversation.item.create",
            item: {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text }],
            },
          });
        },
        close,
      };
    },

    async startWebRtcDictation(opts): Promise<ActiveDictationDriverHandle> {
      if (!isWebAudioSupported() || !navigator?.mediaDevices || !RTCPeerConnection) {
        throw new Error("WebRTC dictation is only available on Paseo Desktop or Web.");
      }

      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      const pc = new RTCPeerConnection();
      let closed = false;

      const close = async () => {
        if (closed) return;
        closed = true;
        try {
          dc.close();
        } catch {
          // ignore
        }
        try {
          pc.close();
        } catch {
          // ignore
        }
        stopMediaStream(micStream);
      };

      for (const track of micStream.getAudioTracks()) {
        pc.addTrack(track, micStream);
      }

      const dc = pc.createDataChannel("oai-events");
      let readyFired = false;
      let resolvePendingCommit: (() => void) | null = null;
      const fireReady = () => {
        if (readyFired || closed) return;
        readyFired = true;
        opts.onReady();
      };

      dc.onopen = fireReady;
      dc.onmessage = (ev) => {
        if (closed || typeof ev.data !== "string") return;
        let msg: Record<string, any>;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        const type = String(msg.type ?? "");
        if (type === "conversation.item.input_audio_transcription.delta") {
          if (typeof msg.delta === "string" && msg.delta.length > 0) {
            opts.onDelta(String(msg.item_id ?? "dict"), msg.delta);
          }
        } else if (type === "conversation.item.input_audio_transcription.completed") {
          const text = typeof msg.transcript === "string" ? msg.transcript.trim() : "";
          if (text) {
            opts.onCompleted(String(msg.item_id ?? `dict_${Date.now()}`), text);
          }
          resolvePendingCommit?.();
          resolvePendingCommit = null;
        } else if (type === "error") {
          opts.onError(
            typeof msg.error?.message === "string" ? msg.error.message : "Dictation error",
          );
          resolvePendingCommit?.();
          resolvePendingCommit = null;
        }
      };

      pc.onconnectionstatechange = () => {
        if (closed) return;
        if (pc.connectionState === "connected") fireReady();
        else if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          resolvePendingCommit?.();
          resolvePendingCommit = null;
          opts.onClosed("Dictation connection closed.");
        }
      };

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIceGathering(pc, 2000);
        const exchanged = await opts.exchangeSdp(pc.localDescription?.sdp ?? offer.sdp);
        await pc.setRemoteDescription({ type: "answer", sdp: exchanged.sdpAnswer });
      } catch (err) {
        await close();
        throw err;
      }

      return {
        async commitAndClose() {
          if (!closed && dc.readyState === "open") {
            const waitDone = new Promise<void>((resolve) => {
              let settled = false;
              const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (resolvePendingCommit === finish) resolvePendingCommit = null;
                resolve();
              };
              const timer = setTimeout(finish, 1800);
              resolvePendingCommit = finish;
            });
            try {
              dc.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
              await waitDone;
            } catch {
              resolvePendingCommit?.();
            }
          }
          await close();
        },
        close,
      };
    },

    async startWsAudioBridge(opts): Promise<WsAudioBridgeHandle> {
      if (
        Platform.OS !== "web" ||
        !navigator?.mediaDevices ||
        typeof AudioContext === "undefined"
      ) {
        throw new Error("Web Audio is only available on Paseo Desktop or Web.");
      }

      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      const ctx = new AudioContext({ sampleRate: 24000 });
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }

      const sourceNode = ctx.createMediaStreamSource(micStream);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      let muted = false;
      let closed = false;
      let captureNode: any = null;
      let workletUrl: string | null = null;
      let pendingSamples: number[] = [];
      const CHUNK_SAMPLES_24K = 2400; // 100ms at 24kHz

      const handleFloatChunk = (chunk: Float32Array) => {
        if (closed || muted || opts.shouldSuppressUplink()) return;
        const pcm = downsampleFloat32ToInt16(chunk, ctx.sampleRate, 24000);
        for (let i = 0; i < pcm.length; i += 1) {
          pendingSamples.push(pcm[i]);
        }
        while (pendingSamples.length >= CHUNK_SAMPLES_24K) {
          const slice = pendingSamples.splice(0, CHUNK_SAMPLES_24K);
          opts.onAudioChunkBase64(encodePcm16Base64(Int16Array.from(slice)));
        }
      };

      // Prefer Blob-loaded AudioWorklet; fall back cleanly to ScriptProcessorNode if restricted.
      let workletLoaded = false;
      if (
        ctx.audioWorklet &&
        typeof AudioWorkletNode !== "undefined" &&
        typeof Blob !== "undefined" &&
        typeof URL !== "undefined" &&
        typeof (URL as any).createObjectURL === "function"
      ) {
        try {
          const BrowserBlob = Blob as unknown as new (parts: string[], opts: { type: string }) => unknown;
          workletUrl = (URL as any).createObjectURL(
            new BrowserBlob([WORKLET_PROCESSOR_CODE], { type: "application/javascript" }),
          );
          await ctx.audioWorklet.addModule(workletUrl);
          captureNode = new AudioWorkletNode(ctx, "paseo-pcm-capture");
          captureNode.port.onmessage = (ev: { data: ArrayBuffer }) => {
            if (ev.data instanceof ArrayBuffer) {
              handleFloatChunk(new Float32Array(ev.data));
            }
          };
          sourceNode.connect(captureNode);
          captureNode.connect(silentGain);
          silentGain.connect(ctx.destination);
          workletLoaded = true;
        } catch {
          workletLoaded = false;
        }
      }

      if (!workletLoaded) {
        captureNode = ctx.createScriptProcessor(2048, 1, 1);
        captureNode.onaudioprocess = (ev: any) => {
          const inputData = ev.inputBuffer.getChannelData(0);
          handleFloatChunk(new Float32Array(inputData));
        };
        sourceNode.connect(captureNode);
        captureNode.connect(silentGain);
        silentGain.connect(ctx.destination);
      }

      // Playback pipeline (voice mode only): route via loopback RTCPeerConnection for WebRTC AEC.
      let playbackDest: any = ctx.destination;
      let loopbackSink: { close: () => void } | null = null;
      if (opts.mode === "voice" && typeof ctx.createMediaStreamDestination === "function") {
        const mediaDest = ctx.createMediaStreamDestination();
        const sink = await createLoopbackAecSink(mediaDest.stream);
        if (sink) {
          playbackDest = mediaDest;
          loopbackSink = sink;
        }
      }

      let nextPlayTime = 0;
      const activeSources = new Set<any>();

      const flushPlayback = () => {
        for (const src of activeSources) {
          try {
            src.stop();
            src.disconnect();
          } catch {
            // ignore
          }
        }
        activeSources.clear();
        nextPlayTime = 0;
      };

      const enqueuePcm16Base64 = (pcm16Base64: string) => {
        if (closed || opts.mode !== "voice") return;
        const floats = decodePcm16Base64(pcm16Base64);
        if (floats.length === 0) return;
        if (ctx.state === "suspended") {
          void ctx.resume().catch(() => {});
        }
        const buffer = ctx.createBuffer(1, floats.length, 24000);
        buffer.copyToChannel(floats, 0);
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        node.connect(playbackDest);
        const now = ctx.currentTime;
        const startAt = Math.max(now + 0.015, nextPlayTime);
        nextPlayTime = startAt + buffer.duration;
        activeSources.add(node);
        node.onended = () => {
          activeSources.delete(node);
        };
        node.start(startAt);
      };

      return {
        setMuted(nextMuted: boolean) {
          muted = nextMuted;
          for (const track of micStream.getAudioTracks()) {
            track.enabled = !nextMuted;
          }
        },
        enqueuePcm16Base64,
        flushPlayback,
        setAssistantSpeaking(_speaking: boolean) {
          // Observed via shouldSuppressUplink callback from VoiceController
        },
        async close() {
          if (closed) return;
          closed = true;
          flushPlayback();
          pendingSamples = [];
          try {
            captureNode?.disconnect();
            sourceNode?.disconnect();
            silentGain?.disconnect();
          } catch {
            // ignore
          }
          if (workletUrl && typeof (URL as any).revokeObjectURL === "function") {
            try {
              (URL as any).revokeObjectURL(workletUrl);
            } catch {
              // ignore
            }
          }
          loopbackSink?.close();
          stopMediaStream(micStream);
          await ctx.close().catch(() => {});
        },
      };
    },
  };
}

export function installNativeButtonTakeover(opts: {
  getFlags: () => { voiceMode: boolean; dictation: boolean; isCallActive: boolean };
  hasFocusedHostComposer: () => boolean;
  onVoiceModePress: () => void;
  onDictationPress: () => void;
}): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document) {
    return () => {};
  }

  let suppressedEl: MinimalDomElement | null = null;
  let lastTriggerAt = 0;

  const findMatchedButton = (target: unknown): {
    el: MinimalDomElement;
    kind: "voice_mode" | "dictation";
  } | null => {
    if (!target || typeof target !== "object") return null;
    const maybeEl = target as Partial<MinimalDomElement>;
    if (typeof maybeEl.closest !== "function") return null;
    const button = maybeEl.closest('[role="button"], button');
    if (!button) return null;
    const kind = classifyNativeButtonLabel(button.getAttribute("aria-label"));
    if (!kind) return null;

    const flags = opts.getFlags();
    if (kind === "voice_mode" && !flags.voiceMode) return null;
    if (kind === "dictation" && !flags.dictation && !(flags.voiceMode && flags.isCallActive)) {
      return null;
    }
    if (!opts.hasFocusedHostComposer()) return null;
    return { el: button, kind };
  };

  const triggerOnce = (kind: "voice_mode" | "dictation") => {
    const now = Date.now();
    if (now - lastTriggerAt < 250) return;
    lastTriggerAt = now;
    if (kind === "voice_mode") {
      opts.onVoiceModePress();
    } else {
      opts.onDictationPress();
    }
  };

  const onPointerDown = (ev: MinimalDomEvent) => {
    const matched = findMatchedButton(ev.target);
    if (!matched) {
      suppressedEl = null;
      return;
    }
    suppressedEl = matched.el;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };

  const onPointerUp = (ev: MinimalDomEvent) => {
    const matched = findMatchedButton(ev.target);
    const wasSuppressed = suppressedEl !== null;
    suppressedEl = null;
    if (!matched && !wasSuppressed) return;
    if (matched) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }
  };

  const onPointerCancel = () => {
    suppressedEl = null;
  };

  const onClick = (ev: MinimalDomEvent) => {
    const matched = findMatchedButton(ev.target);
    suppressedEl = null;
    if (!matched) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    triggerOnce(matched.kind);
  };

  const onKeyDown = (ev: MinimalDomEvent) => {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    const matched = findMatchedButton(ev.target);
    if (!matched) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    triggerOnce(matched.kind);
  };

  document.addEventListener("pointerdown", onPointerDown, { capture: true });
  document.addEventListener("pointerup", onPointerUp, { capture: true });
  document.addEventListener("pointercancel", onPointerCancel, { capture: true });
  document.addEventListener("click", onClick, { capture: true });
  document.addEventListener("keydown", onKeyDown, { capture: true });

  return () => {
    document.removeEventListener("pointerdown", onPointerDown, { capture: true });
    document.removeEventListener("pointerup", onPointerUp, { capture: true });
    document.removeEventListener("pointercancel", onPointerCancel, { capture: true });
    document.removeEventListener("click", onClick, { capture: true });
    document.removeEventListener("keydown", onKeyDown, { capture: true });
  };
}
