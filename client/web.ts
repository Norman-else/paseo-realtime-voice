import type { PluginTheme } from "@getpaseo/plugin";
import { Platform } from "react-native";
import { classifyNativeButtonLabel } from "../shared/native-labels";
import { decodePcm16Base64, downsampleFloat32ToInt16, encodePcm16Base64 } from "./pcm";
import type {
  ActiveDictationDriverHandle,
  ActiveVoiceDriverHandle,
  VoiceRuntimeDriver,
  VoiceStoreSnapshot,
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
interface MinimalDomRect {
  left: number;
  top: number;
  width: number;
  height: number;
  bottom: number;
  right: number;
}
interface MinimalDomElement {
  isConnected?: boolean;
  parentElement: MinimalDomElement | null;
  style: Record<string, string>;
  textContent: string | null;
  innerHTML: string;
  id: string;
  title: string;
  disabled?: boolean;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  closest(selector: string): MinimalDomElement | null;
  querySelector(selector: string): MinimalDomElement | null;
  querySelectorAll(selector: string): readonly MinimalDomElement[];
  getBoundingClientRect(): MinimalDomRect;
  appendChild(child: MinimalDomElement): MinimalDomElement;
  remove(): void;
  addEventListener(type: string, listener: (ev: MinimalDomEvent) => void, options?: { capture?: boolean }): void;
  removeEventListener(type: string, listener: (ev: MinimalDomEvent) => void, options?: { capture?: boolean }): void;
}
interface MinimalAudioElement extends MinimalDomElement {
  autoplay: boolean;
  srcObject: MinimalMediaStream | null;
  play(): Promise<void>;
  pause(): void;
}
interface MinimalDomEvent {
  target: unknown;
  key?: string;
  shiftKey?: boolean;
  repeat?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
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
      head?: MinimalDomElement;
      body?: MinimalDomElement;
      createElement(tag: string): MinimalDomElement;
      getElementById(id: string): MinimalDomElement | null;
      querySelectorAll(selector: string): readonly MinimalDomElement[];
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
declare const window:
  | {
      innerWidth: number;
      innerHeight: number;
      getComputedStyle?(el: MinimalDomElement): Record<string, string>;
      addEventListener(type: string, listener: () => void, options?: { capture?: boolean }): void;
      removeEventListener(type: string, listener: () => void, options?: { capture?: boolean }): void;
    }
  | undefined;
declare const ResizeObserver:
  | (new (cb: () => void) => { observe(el: MinimalDomElement): void; disconnect(): void })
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
  const el = document.createElement("audio") as MinimalAudioElement;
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

function createStreamVolumeMonitor(
  onVolume: ((volume: number) => void) | undefined,
): {
  addStream(stream: MinimalMediaStream): void;
  close(): void;
} {
  if (!onVolume || typeof AudioContext === "undefined") {
    return { addStream: () => {}, close: () => {} };
  }
  let ctx: any = null;
  const analysers: Array<{ analyser: any; data: Uint8Array }> = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let smoothed = 0;

  const startLoop = () => {
    if (timer !== null) return;
    timer = setInterval(() => {
      let peak = 0;
      for (const entry of analysers) {
        try {
          entry.analyser.getByteTimeDomainData(entry.data);
          let sumSq = 0;
          for (let i = 0; i < entry.data.length; i += 1) {
            const norm = (entry.data[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / entry.data.length);
          const scaled = Math.min(1, rms * 4.2);
          if (scaled > peak) peak = scaled;
        } catch {
          // ignore
        }
      }
      smoothed = peak > smoothed ? smoothed * 0.35 + peak * 0.65 : smoothed * 0.72 + peak * 0.28;
      onVolume(smoothed < 0.015 ? 0 : smoothed);
    }, 45);
  };

  return {
    addStream(stream: MinimalMediaStream) {
      try {
        if (!ctx) {
          ctx = new AudioContext();
          if (ctx.state === "suspended") void ctx.resume().catch(() => {});
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.5;
        source.connect(analyser);
        analysers.push({ analyser, data: new Uint8Array(analyser.fftSize) });
        startLoop();
      } catch {
        // non-fatal meter setup failure
      }
    },
    close() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      analysers.length = 0;
      onVolume(0);
      if (ctx) {
        const toClose = ctx;
        ctx = null;
        void toClose.close?.().catch(() => {});
      }
    },
  };
}

function computeFloatChunkVolume(chunk: Float32Array): number {
  if (chunk.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < chunk.length; i += 1) {
    sumSq += chunk[i] * chunk[i];
  }
  const rms = Math.sqrt(sumSq / chunk.length);
  return Math.min(1, rms * 4.2);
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

      const meter = createStreamVolumeMonitor(opts.onVolume);
      meter.addStream(micStream);

      const pc = new RTCPeerConnection();
      let remoteAudioEl: MinimalAudioElement | null = null;
      let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let closed = false;

      const clearDisconnectTimer = () => {
        if (disconnectTimer !== null) {
          clearTimeout(disconnectTimer);
          disconnectTimer = null;
        }
      };

      const close = async () => {
        if (closed) return;
        closed = true;
        clearDisconnectTimer();
        meter.close();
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
          meter.addStream(ev.streams[0]);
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

      dc.onclose = () => {
        if (closed) return;
        opts.onClosed("Realtime data channel closed.");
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
          clearDisconnectTimer();
          fireReady();
        } else if (state === "failed" || state === "closed") {
          clearDisconnectTimer();
          opts.onClosed("WebRTC connection ended.");
        } else if (state === "disconnected") {
          clearDisconnectTimer();
          // Allow 15s for transient Wi-Fi / VPN / ICE consent recovery before ending the call.
          disconnectTimer = setTimeout(() => {
            disconnectTimer = null;
            if (!closed && (pc.connectionState === "disconnected" || pc.connectionState === "failed")) {
              opts.onClosed("WebRTC connection lost (network or sleep).");
            }
          }, 15_000);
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
          if (muted) opts.onVolume?.(0);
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

      const meter = createStreamVolumeMonitor(opts.onVolume);
      meter.addStream(micStream);

      const pc = new RTCPeerConnection();
      let closed = false;

      const close = async () => {
        if (closed) return;
        closed = true;
        meter.close();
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
        if (closed) return;
        if (muted || opts.shouldSuppressUplink()) {
          if (muted) opts.onVolume?.(0);
          return;
        }
        opts.onVolume?.(computeFloatChunkVolume(chunk));
        const pcm = downsampleFloat32ToInt16(chunk, ctx.sampleRate, 24000);
        for (let i = 0; i < pcm.length; i += 1) {
          pendingSamples.push(pcm[i]);
        }
        while (pendingSamples.length >= CHUNK_SAMPLES_24K) {
          const slice = pendingSamples.splice(0, CHUNK_SAMPLES_24K);
          opts.onAudioChunkBase64(encodePcm16Base64(Int16Array.from(slice)));
        }
      };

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
        opts.onVolume?.(computeFloatChunkVolume(floats));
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
          if (nextMuted) opts.onVolume?.(0);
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
          opts.onVolume?.(0);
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

// ============================================================================
// Native Paseo Composer Button Takeover + In-Place Native Overlay UI
// ============================================================================

function parseCssPx(value: string | undefined): number {
  if (!value) return 0;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function snapToRoundedComposerBox(el: MinimalDomElement): MinimalDomElement {
  let best = el;
  const baseRect = el.getBoundingClientRect();
  const baseRadius = parseCssPx(window?.getComputedStyle?.(el)?.borderRadius);
  if (baseRadius >= 8) return el;

  let cur = el.parentElement;
  for (let i = 0; i < 3 && cur; i += 1) {
    const rect = cur.getBoundingClientRect();
    if (rect.height > baseRect.height + 40 || rect.width > baseRect.width + 48) {
      break;
    }
    const radius = parseCssPx(window?.getComputedStyle?.(cur)?.borderRadius);
    if (radius >= 8) {
      best = cur;
      break;
    }
    cur = cur.parentElement;
  }
  return best;
}

function findComposerBoxFromButton(buttonEl: MinimalDomElement | null): MinimalDomElement | null {
  let cur: MinimalDomElement | null = buttonEl;
  for (let depth = 0; cur && depth < 14; depth += 1) {
    const hasEditor = Boolean(
      cur.querySelector('[contenteditable="true"], textarea, [role="textbox"]'),
    );
    if (hasEditor) {
      const rect = cur.getBoundingClientRect();
      if (rect.width >= 200 && rect.height >= 44) {
        return snapToRoundedComposerBox(cur);
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

function findVisibleComposerBox(): MinimalDomElement | null {
  if (typeof document === "undefined" || !document) return null;
  const editors = document.querySelectorAll('[contenteditable="true"], textarea, [role="textbox"]');
  let best: MinimalDomElement | null = null;
  let bestBottom = -1;
  for (const editor of editors) {
    const edRect = editor.getBoundingClientRect();
    if (edRect.width < 120 || edRect.height < 16) continue;
    let cur: MinimalDomElement | null = editor.parentElement;
    for (let depth = 0; cur && depth < 10; depth += 1) {
      const buttons = cur.querySelectorAll('[role="button"], button');
      let hasComposerBtn = false;
      for (const b of buttons) {
        if (classifyNativeButtonLabel(b.getAttribute("aria-label"))) {
          hasComposerBtn = true;
          break;
        }
      }
      if (hasComposerBtn) {
        const rect = cur.getBoundingClientRect();
        if (rect.width >= 200 && rect.height >= 44 && rect.bottom > bestBottom) {
          best = snapToRoundedComposerBox(cur);
          bestBottom = rect.bottom;
        }
        break;
      }
      cur = cur.parentElement;
    }
  }
  return best;
}

export function installNativeButtonTakeover(opts: {
  getFlags: () => { voiceMode: boolean; dictation: boolean; isCallActive: boolean };
  hasFocusedHostComposer: () => boolean;
  onVoiceModePress: (composerAnchorEl: unknown) => void;
  onDictationPress: (composerAnchorEl: unknown) => void;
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
    if (button.disabled || button.getAttribute("aria-disabled") === "true") return null;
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

  const triggerOnce = (el: MinimalDomElement, kind: "voice_mode" | "dictation") => {
    const now = Date.now();
    if (now - lastTriggerAt < 250) return;
    lastTriggerAt = now;
    const composerBox = findComposerBoxFromButton(el);
    if (kind === "voice_mode") {
      opts.onVoiceModePress(composerBox);
    } else {
      opts.onDictationPress(composerBox);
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
    triggerOnce(matched.el, matched.kind);
  };

  const onKeyDown = (ev: MinimalDomEvent) => {
    if (ev.repeat || (ev.key !== "Enter" && ev.key !== " ")) return;
    const matched = findMatchedButton(ev.target);
    if (!matched) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    triggerOnce(matched.el, matched.kind);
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

const OVERLAY_STYLE_ID = "paseo-realtime-voice-native-overlay-styles";

function ensureOverlayStyles() {
  if (typeof document === "undefined" || !document || !document.head) return;
  if (document.getElementById(OVERLAY_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = OVERLAY_STYLE_ID;
  style.textContent = `
    @keyframes paseo-rt-spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
    @keyframes paseo-rt-pulse {
      0%, 100% { transform: scaleY(1); }
      50% { transform: scaleY(1.22); }
    }
    .paseo-rt-btn {
      transition: opacity 120ms ease, transform 100ms ease, filter 120ms ease;
      cursor: pointer;
      border: none;
      outline: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      user-select: none;
    }
    .paseo-rt-btn:hover { filter: brightness(1.08); }
    .paseo-rt-btn:active { transform: scale(0.95); }
    .paseo-rt-spinner {
      width: 20px;
      height: 20px;
      border-radius: 9999px;
      border: 2.5px solid rgba(255,255,255,0.28);
      border-top-color: currentColor;
      animation: paseo-rt-spin 750ms linear infinite;
    }
  `;
  document.head.appendChild(style);
}

const SVG_X = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
const SVG_PENCIL = `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/></svg>`;
const SVG_ARROW_UP = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>`;
const SVG_MIC = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>`;
const SVG_MIC_OFF = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><line x1="2" x2="22" y1="2" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" x2="12" y1="19" y2="22"/></svg>`;
const SVG_STOP_SQUARE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect width="16" height="16" x="4" y="4" rx="2.5"/></svg>`;
const SVG_EXPAND = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/></svg>`;

function formatDuration(startedAt: number | null): string {
  if (!startedAt) return "00:00";
  const elapsed = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const mins = Math.floor(elapsed / 60);
  const secs = elapsed % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

export interface NativeComposerOverlayController {
  setAnchor(anchorEl: unknown): void;
  reposition(): void;
  setSuppressed(suppressed: boolean): void;
  setTheme(colors: PluginTheme["colors"]): void;
  render(snapshot: VoiceStoreSnapshot): void;
  setVolume(volume: number): void;
  destroy(): void;
}

/**
 * Renders Paseo's exact native DictationOverlay and RealtimeVoiceOverlay directly over the
 * active composer box on Desktop / Web (zero Popover modal).
 */
export function createNativeComposerOverlay(actions: {
  onCancelDictation: () => void;
  onAcceptDictation: (send: boolean) => void;
  onToggleMute: () => void;
  onStopCall: () => void;
  onReconnectCall: () => void;
  onInterrupt: () => void;
  onOpenConsole: () => void;
  onOpenSettings: () => void;
  onDismissError: () => void;
}): NativeComposerOverlayController {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document) {
    return {
      setAnchor: () => {},
      reposition: () => {},
      setSuppressed: () => {},
      setTheme: () => {},
      render: () => {},
      setVolume: () => {},
      destroy: () => {},
    };
  }

  ensureOverlayStyles();

  let colors: PluginTheme["colors"] = {
    surface0: "#111215",
    surface1: "#191a1f",
    surface2: "#23252c",
    border: "#2e313b",
    foreground: "#f4f5f7",
    foregroundMuted: "#9ca3af",
    accent: "#3b82f6",
    accentForeground: "#ffffff",
    statusSuccess: "#22c55e",
    statusWarning: "#f59e0b",
    statusDanger: "#dc2626",
  };

  let anchorEl: MinimalDomElement | null = null;
  let rootEl: MinimalDomElement | null = null;
  let meterBars: MinimalDomElement[] = [];
  let timerEl: MinimalDomElement | null = null;
  let previewEl: MinimalDomElement | null = null;
  let voiceCaptionEl: MinimalDomElement | null = null;
  let resizeObserver: { observe(el: MinimalDomElement): void; disconnect(): void } | null = null;
  let durationInterval: ReturnType<typeof setInterval> | null = null;
  let keydownAttached = false;
  let currentMode: "none" | "dictation" | "voice" | "error" | "notice" = "none";
  let renderedKey = "";
  let suppressed = false;
  let lastSnapshot: VoiceStoreSnapshot | null = null;
  let lastVolume = 0;

  const positionRoot = () => {
    if (!rootEl) return;
    let target = anchorEl;
    if (!target || !target.isConnected || target.getBoundingClientRect().width < 200) {
      target = findVisibleComposerBox();
      anchorEl = target;
    }
    const rect = target?.getBoundingClientRect();
    if (rect && rect.width >= 200 && rect.height >= 40) {
      const computed = window?.getComputedStyle?.(target!);
      const parsedRadius = parseCssPx(computed?.borderRadius);
      rootEl.style.left = `${Math.round(rect.left)}px`;
      rootEl.style.top = `${Math.round(rect.top)}px`;
      rootEl.style.bottom = "";
      rootEl.style.width = `${Math.round(rect.width)}px`;
      rootEl.style.minHeight = `${Math.max(68, Math.round(rect.height))}px`;
      rootEl.style.height = `${Math.max(68, Math.round(rect.height))}px`;
      rootEl.style.borderRadius = parsedRadius >= 6 && computed?.borderRadius ? computed.borderRadius : "16px";
      rootEl.style.transform = "none";
    } else {
      const vw = window?.innerWidth ?? 1200;
      const width = Math.min(620, Math.max(320, vw - 48));
      rootEl.style.left = "50%";
      rootEl.style.top = "";
      rootEl.style.bottom = "20px";
      rootEl.style.width = `${width}px`;
      rootEl.style.height = "68px";
      rootEl.style.minHeight = "68px";
      rootEl.style.borderRadius = "16px";
      rootEl.style.transform = "translateX(-50%)";
    }
  };

  const onWindowLayout = () => positionRoot();

  const onGlobalKeyDown = (ev: MinimalDomEvent) => {
    if (currentMode !== "dictation") return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      actions.onCancelDictation();
    } else if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      actions.onAcceptDictation(false);
    }
  };

  const unmount = () => {
    if (durationInterval !== null) {
      clearInterval(durationInterval);
      durationInterval = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    window?.removeEventListener("resize", onWindowLayout);
    window?.removeEventListener("scroll", onWindowLayout, { capture: true });
    if (keydownAttached) {
      document?.removeEventListener("keydown", onGlobalKeyDown, { capture: true });
      keydownAttached = false;
    }
    if (rootEl) {
      rootEl.remove();
      rootEl = null;
    }
    meterBars = [];
    timerEl = null;
    previewEl = null;
    voiceCaptionEl = null;
    currentMode = "none";
    renderedKey = "";
  };

  const ensureMounted = () => {
    if (!rootEl && document?.body) {
      rootEl = document.createElement("div");
      rootEl.setAttribute("data-paseo-realtime-overlay", "true");
      Object.assign(rootEl.style, {
        position: "fixed",
        zIndex: "9990",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 16px",
        gap: "12px",
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
        boxShadow: "0 8px 28px rgba(0,0,0,0.28)",
      });
      document.body.appendChild(rootEl);
      window?.addEventListener("resize", onWindowLayout);
      window?.addEventListener("scroll", onWindowLayout, { capture: true });
      if (typeof ResizeObserver !== "undefined" && anchorEl) {
        resizeObserver = new ResizeObserver(positionRoot);
        resizeObserver.observe(anchorEl);
      }
    }
    positionRoot();
  };

  const applyMeterVisual = (volume: number, muted: boolean, active: boolean) => {
    if (meterBars.length !== 3) return;
    const multipliers = [1.2, 1.05, 0.9];
    const minH = 12;
    const maxBoost = 28;
    const v = muted ? 0 : volume;
    const baseOpacity = muted ? 0.3 : active ? 0.92 : 0.55;
    for (let i = 0; i < 3; i += 1) {
      const bar = meterBars[i];
      const h = Math.round(minH + maxBoost * v * multipliers[i]);
      bar.style.height = `${h}px`;
      bar.style.opacity = String(Math.min(1, baseOpacity + (active && !muted ? v * 0.25 : 0)));
      bar.style.animation =
        !muted && v < 0.02
          ? `paseo-rt-pulse ${800 + i * 200}ms ease-in-out ${i * 180}ms infinite`
          : "none";
    }
  };

  const makeCircleButton = (opts: {
    size: number;
    bg: string;
    color: string;
    border?: string;
    svg: string;
    title: string;
    onClick: () => void;
  }): MinimalDomElement => {
    const btn = document!.createElement("button");
    btn.setAttribute("type", "button");
    btn.setAttribute("aria-label", opts.title);
    btn.setAttribute("class", "paseo-rt-btn");
    btn.title = opts.title;
    Object.assign(btn.style, {
      width: `${opts.size}px`,
      height: `${opts.size}px`,
      borderRadius: "9999px",
      backgroundColor: opts.bg,
      color: opts.color,
      border: opts.border ?? "none",
      padding: "0",
    });
    btn.innerHTML = opts.svg;
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      opts.onClick();
    });
    return btn;
  };

  const createMeterElement = (barColor: string): MinimalDomElement => {
    const wrap = document!.createElement("div");
    Object.assign(wrap.style, {
      display: "flex",
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: "8px",
      width: "44px",
      height: "44px",
      flexShrink: "0",
    });
    meterBars = [];
    for (let i = 0; i < 3; i += 1) {
      const bar = document!.createElement("div");
      Object.assign(bar.style, {
        width: "8px",
        height: "12px",
        borderRadius: "4px",
        backgroundColor: barColor,
        transition: "height 75ms cubic-bezier(0.22, 1, 0.36, 1), opacity 120ms ease",
      });
      wrap.appendChild(bar);
      meterBars.push(bar);
    }
    return wrap;
  };

  const render = (snap: VoiceStoreSnapshot) => {
    lastSnapshot = snap;

    const isDictation =
      snap.dictationStatus === "connecting" ||
      snap.dictationStatus === "listening" ||
      snap.dictationStatus === "committing";
    const isVoice = snap.callStatus === "connecting" || snap.callStatus === "connected";
    const isError =
      !isDictation &&
      !isVoice &&
      Boolean(snap.error) &&
      (snap.callStatus === "error" || snap.dictationStatus === "error");
    const isNotice = !isDictation && !isVoice && !isError && Boolean(snap.disconnectNotice);

    if (suppressed || (!isDictation && !isVoice && !isError && !isNotice)) {
      unmount();
      return;
    }

    ensureMounted();
    if (!rootEl) return;

    if (isDictation) {
      const nextKey = `dictation:${snap.dictationStatus}`;
      currentMode = "dictation";
      if (!keydownAttached) {
        document?.addEventListener("keydown", onGlobalKeyDown, { capture: true });
        keydownAttached = true;
      }

      if (renderedKey !== nextKey) {
        renderedKey = nextKey;
        if (durationInterval !== null) {
          clearInterval(durationInterval);
          durationInterval = null;
        }
        rootEl.innerHTML = "";
        meterBars = [];
        timerEl = null;
        previewEl = null;
        voiceCaptionEl = null;

        rootEl.style.backgroundColor = colors.accent;
        rootEl.style.border = "none";
        rootEl.style.color = colors.accentForeground;

        // Left: Cancel (X) button — exact Paseo DictationOverlay tone="dim"
        const cancelBtn = makeCircleButton({
          size: 44,
          bg: "rgba(0, 0, 0, 0.16)",
          color: colors.accentForeground,
          svg: SVG_X,
          title: "Cancel dictation (Esc)",
          onClick: actions.onCancelDictation,
        });
        rootEl.appendChild(cancelBtn);

        // Center: 3-bar VolumeMeter + tabular-nums timer + subtle live preview
        const center = document!.createElement("div");
        Object.assign(center.style, {
          flex: "1",
          minWidth: "0",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "2px",
        });

        const topRow = document!.createElement("div");
        Object.assign(topRow.style, {
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: "14px",
        });

        topRow.appendChild(createMeterElement(colors.accentForeground));

        timerEl = document!.createElement("span");
        Object.assign(timerEl.style, {
          fontSize: "17px",
          fontWeight: "600",
          fontVariantNumeric: "tabular-nums",
          color: colors.accentForeground,
        });
        topRow.appendChild(timerEl);
        center.appendChild(topRow);

        previewEl = document!.createElement("div");
        Object.assign(previewEl.style, {
          maxWidth: "100%",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          fontSize: "12px",
          opacity: "0.88",
          color: colors.accentForeground,
          display: "none",
        });
        center.appendChild(previewEl);
        rootEl.appendChild(center);

        // Right: Insert (Pencil) + Send (ArrowUp) — exact Paseo DictationOverlay actions
        const right = document!.createElement("div");
        Object.assign(right.style, {
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: "8px",
          width: "96px",
          flexShrink: "0",
        });

        if (snap.dictationStatus === "connecting" || snap.dictationStatus === "committing") {
          const spinWrap = document!.createElement("div");
          Object.assign(spinWrap.style, {
            width: "44px",
            height: "44px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: colors.accentForeground,
          });
          const spinner = document!.createElement("div");
          spinner.setAttribute("class", "paseo-rt-spinner");
          spinWrap.appendChild(spinner);
          right.appendChild(spinWrap);
        } else {
          right.appendChild(
            makeCircleButton({
              size: 44,
              bg: "rgba(255, 255, 255, 0.24)",
              color: colors.accentForeground,
              svg: SVG_PENCIL,
              title: "Insert into composer (Enter)",
              onClick: () => actions.onAcceptDictation(false),
            }),
          );
          right.appendChild(
            makeCircleButton({
              size: 44,
              bg: colors.accentForeground,
              color: colors.accent,
              svg: SVG_ARROW_UP,
              title: "Insert and send",
              onClick: () => actions.onAcceptDictation(true),
            }),
          );
        }
        rootEl.appendChild(right);

        if (snap.dictationStatus === "listening") {
          durationInterval = setInterval(() => {
            if (timerEl && lastSnapshot?.dictationStartedAt) {
              timerEl.textContent = formatDuration(lastSnapshot.dictationStartedAt);
            }
          }, 500);
        }
      }

      if (timerEl) {
        timerEl.textContent =
          snap.dictationStatus === "connecting"
            ? "Connecting..."
            : snap.dictationStatus === "committing"
              ? "Transcribing..."
              : formatDuration(snap.dictationStartedAt);
      }
      if (previewEl) {
        if (snap.dictationPreview) {
          previewEl.textContent = snap.dictationPreview;
          previewEl.style.display = "block";
        } else {
          previewEl.textContent = "";
          previewEl.style.display = "none";
        }
      }

      applyMeterVisual(
        lastVolume,
        snap.dictationStatus !== "listening",
        snap.dictationStatus === "listening",
      );
      return;
    }

    if (keydownAttached) {
      document?.removeEventListener("keydown", onGlobalKeyDown, { capture: true });
      keydownAttached = false;
    }

    if (durationInterval !== null) {
      clearInterval(durationInterval);
      durationInterval = null;
    }

    if (isVoice) {
      const nextKey = `voice:${snap.callStatus}:${snap.muted}`;
      currentMode = "voice";

      if (renderedKey !== nextKey) {
        renderedKey = nextKey;
        rootEl.innerHTML = "";
        meterBars = [];
        timerEl = null;
        previewEl = null;
        voiceCaptionEl = null;

        rootEl.style.backgroundColor = colors.surface1;
        rootEl.style.border = `1px solid ${colors.border}`;
        rootEl.style.color = colors.foreground;

        // Center: 3-bar VolumeMeter + optional single-line live caption (no title header)
        const center = document!.createElement("div");
        Object.assign(center.style, {
          flex: "1",
          minWidth: "0",
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: "16px",
        });

        center.appendChild(createMeterElement(colors.foreground));

        voiceCaptionEl = document!.createElement("div");
        Object.assign(voiceCaptionEl.style, {
          minWidth: "0",
          maxWidth: "74%",
          fontSize: "13px",
          color: colors.foregroundMuted,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          cursor: "pointer",
          display: "none",
        });
        voiceCaptionEl.title = "Open Realtime Voice Console";
        voiceCaptionEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          actions.onOpenConsole();
        });
        center.appendChild(voiceCaptionEl);

        rootEl.appendChild(center);

        // Right: Expand console (subtle) + Mute (44x44) + Stop (44x44 red square)
        const right = document!.createElement("div");
        Object.assign(right.style, {
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          gap: "8px",
          flexShrink: "0",
        });

        right.appendChild(
          makeCircleButton({
            size: 34,
            bg: "transparent",
            color: colors.foregroundMuted,
            svg: SVG_EXPAND,
            title: "Open Realtime Voice Console",
            onClick: actions.onOpenConsole,
          }),
        );

        const muteBtn = makeCircleButton({
          size: 44,
          bg: snap.muted ? "#dc2626" : colors.surface0,
          color: snap.muted ? "#ffffff" : colors.foreground,
          border: `1px solid ${snap.muted ? "#991b1b" : colors.border}`,
          svg: snap.muted ? SVG_MIC_OFF : SVG_MIC,
          title: snap.muted ? "Unmute" : "Mute",
          onClick: actions.onToggleMute,
        });
        if (snap.callStatus === "connecting") {
          muteBtn.style.opacity = "0.5";
          muteBtn.disabled = true;
        }
        right.appendChild(muteBtn);

        const stopBtn = makeCircleButton({
          size: 44,
          bg: "#dc2626",
          color: "#ffffff",
          border: "1px solid #991b1b",
          svg:
            snap.callStatus === "connecting"
              ? `<div class="paseo-rt-spinner"></div>`
              : SVG_STOP_SQUARE,
          title: "End voice call",
          onClick: actions.onStopCall,
        });
        right.appendChild(stopBtn);

        rootEl.appendChild(right);
      }

      if (voiceCaptionEl) {
        const latest = snap.transcript[snap.transcript.length - 1];
        const lineText =
          snap.callStatus === "connecting"
            ? "Connecting..."
            : snap.activeTool
              ? `Running ${snap.activeTool}...`
              : latest?.text ?? "";
        if (lineText) {
          voiceCaptionEl.textContent = lineText;
          voiceCaptionEl.style.display = "block";
        } else {
          voiceCaptionEl.textContent = "";
          voiceCaptionEl.style.display = "none";
        }
      }

      applyMeterVisual(
        lastVolume,
        snap.muted || snap.callStatus === "connecting",
        snap.speakingState === "speaking" || snap.speakingState === "listening",
      );
      return;
    }

    if (isNotice) {
      const nextNoticeKey = `notice:${snap.disconnectNotice ?? ""}`;
      currentMode = "notice";
      if (renderedKey === nextNoticeKey) return;
      renderedKey = nextNoticeKey;
      rootEl.innerHTML = "";
      meterBars = [];
      timerEl = null;
      previewEl = null;
      voiceCaptionEl = null;

      rootEl.style.backgroundColor = colors.surface1;
      rootEl.style.border = `1px solid ${colors.border}`;
      rootEl.style.color = colors.foreground;

      const msg = document!.createElement("div");
      Object.assign(msg.style, {
        flex: "1",
        minWidth: "0",
        fontSize: "13px",
        color: colors.foregroundMuted,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      });
      msg.textContent = snap.disconnectNotice ?? "Voice call disconnected.";
      msg.title = snap.disconnectNotice ?? "";
      rootEl.appendChild(msg);

      const actionsRow = document!.createElement("div");
      Object.assign(actionsRow.style, {
        display: "flex",
        flexDirection: "row",
        alignItems: "center",
        gap: "8px",
        flexShrink: "0",
      });

      const reconnectBtn = document!.createElement("button");
      reconnectBtn.setAttribute("type", "button");
      reconnectBtn.setAttribute("class", "paseo-rt-btn");
      Object.assign(reconnectBtn.style, {
        padding: "6px 12px",
        borderRadius: "8px",
        backgroundColor: colors.accent,
        color: colors.accentForeground,
        fontSize: "12px",
        fontWeight: "600",
        border: "none",
      });
      reconnectBtn.textContent = "Reconnect";
      reconnectBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        actions.onReconnectCall();
      });
      actionsRow.appendChild(reconnectBtn);

      actionsRow.appendChild(
        makeCircleButton({
          size: 32,
          bg: colors.surface2,
          color: colors.foregroundMuted,
          svg: SVG_X,
          title: "Dismiss",
          onClick: actions.onDismissError,
        }),
      );

      rootEl.appendChild(actionsRow);
      return;
    }

    // Compact inline error bar (replaces Popover errors)
    const nextErrorKey = `error:${snap.error ?? ""}`;
    currentMode = "error";
    if (renderedKey === nextErrorKey) return;
    renderedKey = nextErrorKey;
    rootEl.innerHTML = "";
    meterBars = [];
    timerEl = null;
    previewEl = null;
    voiceCaptionEl = null;

    rootEl.style.backgroundColor = colors.surface1;
    rootEl.style.border = `1px solid ${colors.statusDanger}`;
    rootEl.style.color = colors.foreground;

    const msg = document!.createElement("div");
    Object.assign(msg.style, {
      flex: "1",
      minWidth: "0",
      fontSize: "13px",
      color: colors.statusDanger,
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    });
    msg.textContent = snap.error ?? "Realtime Voice error";
    msg.title = snap.error ?? "";
    rootEl.appendChild(msg);

    const actionsRow = document!.createElement("div");
    Object.assign(actionsRow.style, {
      display: "flex",
      flexDirection: "row",
      alignItems: "center",
      gap: "8px",
      flexShrink: "0",
    });

    const settingsBtn = document!.createElement("button");
    settingsBtn.setAttribute("type", "button");
    settingsBtn.setAttribute("class", "paseo-rt-btn");
    Object.assign(settingsBtn.style, {
      padding: "6px 10px",
      borderRadius: "8px",
      backgroundColor: colors.surface2,
      color: colors.foreground,
      fontSize: "12px",
      border: `1px solid ${colors.border}`,
    });
    settingsBtn.textContent = "Settings";
    settingsBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      actions.onDismissError();
      actions.onOpenSettings();
    });
    actionsRow.appendChild(settingsBtn);

    actionsRow.appendChild(
      makeCircleButton({
        size: 32,
        bg: colors.surface2,
        color: colors.foregroundMuted,
        svg: SVG_X,
        title: "Dismiss",
        onClick: actions.onDismissError,
      }),
    );

    rootEl.appendChild(actionsRow);
  };

  return {
    setAnchor(el: unknown) {
      if (el && typeof el === "object") {
        anchorEl = el as MinimalDomElement;
        if (rootEl && typeof ResizeObserver !== "undefined") {
          resizeObserver?.disconnect();
          resizeObserver = new ResizeObserver(positionRoot);
          resizeObserver.observe(anchorEl);
        }
        positionRoot();
      }
    },
    reposition() {
      anchorEl = null;
      if (rootEl) {
        positionRoot();
      }
    },
    setSuppressed(nextSuppressed: boolean) {
      if (suppressed === nextSuppressed) return;
      suppressed = nextSuppressed;
      if (suppressed) {
        unmount();
      } else if (lastSnapshot) {
        anchorEl = null;
        render(lastSnapshot);
      }
    },
    setTheme(nextColors: PluginTheme["colors"]) {
      const changed =
        colors.surface0 !== nextColors.surface0 ||
        colors.surface1 !== nextColors.surface1 ||
        colors.surface2 !== nextColors.surface2 ||
        colors.border !== nextColors.border ||
        colors.foreground !== nextColors.foreground ||
        colors.foregroundMuted !== nextColors.foregroundMuted ||
        colors.accent !== nextColors.accent ||
        colors.accentForeground !== nextColors.accentForeground ||
        colors.statusDanger !== nextColors.statusDanger;
      if (!changed) return;
      colors = nextColors;
      renderedKey = "";
      if (lastSnapshot && currentMode !== "none") {
        render(lastSnapshot);
      }
    },
    render,
    setVolume(volume: number) {
      lastVolume = volume;
      if (!lastSnapshot || currentMode === "none") return;
      if (currentMode === "dictation") {
        applyMeterVisual(
          volume,
          lastSnapshot.dictationStatus !== "listening",
          lastSnapshot.dictationStatus === "listening",
        );
      } else if (currentMode === "voice") {
        applyMeterVisual(
          volume,
          lastSnapshot.muted || lastSnapshot.callStatus === "connecting",
          lastSnapshot.speakingState === "speaking" || lastSnapshot.speakingState === "listening",
        );
      }
    },
    destroy: unmount,
  };
}
