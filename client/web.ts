import type { PluginTheme } from "@getpaseo/plugin";
import { Platform } from "react-native";
import { classifyNativeButtonLabel, isNativeStopAgentLabel } from "../shared/native-labels";
import { decodePcm16Base64, downsampleFloat32ToInt16, encodePcm16Base64 } from "./pcm";
import {
  NoiseGateProcessor,
  WAVE_BAND_COUNT,
  extractVoiceBandsFromFft,
  extractVoiceBandsFromPcm,
  shapeVoiceAmplitude,
  stepWaveEnvelope,
  type NoiseGateMode,
} from "./wave-math";
import {
  formatToolActivityLabel,
  type ActiveDictationDriverHandle,
  type ActiveVoiceDriverHandle,
  type VoiceRuntimeDriver,
  type VoiceStoreSnapshot,
  type WsAudioBridgeHandle,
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
  scrollTop: number;
  scrollLeft: number;
  readonly scrollHeight: number;
  readonly scrollWidth: number;
  readonly clientHeight: number;
  readonly clientWidth: number;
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
interface MinimalCanvasGradient {
  addColorStop(offset: number, color: string): void;
}
interface MinimalCanvas2dContext {
  globalCompositeOperation: string;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  strokeStyle: string | MinimalCanvasGradient;
  fillStyle: string | MinimalCanvasGradient;
  shadowColor: string;
  shadowBlur: number;
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  stroke(): void;
  fill(): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): MinimalCanvasGradient;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): MinimalCanvasGradient;
}
interface MinimalCanvasElement extends MinimalDomElement {
  width: number;
  height: number;
  getContext(contextId: "2d"): MinimalCanvas2dContext | null;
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
      devicePixelRatio?: number;
      getComputedStyle?(el: MinimalDomElement): Record<string, string>;
      addEventListener(type: string, listener: () => void, options?: { capture?: boolean }): void;
      removeEventListener(type: string, listener: () => void, options?: { capture?: boolean }): void;
    }
  | undefined;
declare const requestAnimationFrame: ((cb: (timeMs: number) => void) => number) | undefined;
declare const cancelAnimationFrame: ((id: number) => void) | undefined;
declare const ResizeObserver:
  | (new (cb: () => void) => { observe(el: MinimalDomElement): void; disconnect(): void })
  | undefined;
declare const MutationObserver:
  | (new (cb: (records: ReadonlyArray<{ target: unknown }>) => void) => {
      observe(target: MinimalDomElement, opts: Record<string, unknown>): void;
      disconnect(): void;
    })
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
  onVolume: ((volume: number, bands?: readonly number[]) => void) | undefined,
): {
  addStream(stream: MinimalMediaStream): void;
  close(): void;
} {
  if (!onVolume || typeof AudioContext === "undefined") {
    return { addStream: () => {}, close: () => {} };
  }
  let ctx: any = null;
  const analysers: Array<{ analyser: any; timeData: Uint8Array; freqData: Uint8Array }> = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let smoothed = 0;
  const smoothedBands = new Array<number>(WAVE_BAND_COUNT).fill(0);

  const startLoop = () => {
    if (timer !== null) return;
    timer = setInterval(() => {
      let peakVol = 0;
      const peakBands = new Array<number>(WAVE_BAND_COUNT).fill(0);
      const sampleRate = typeof ctx?.sampleRate === "number" && ctx.sampleRate > 0 ? ctx.sampleRate : 48000;

      for (const entry of analysers) {
        try {
          entry.analyser.getByteTimeDomainData(entry.timeData);
          let sumSq = 0;
          for (let i = 0; i < entry.timeData.length; i += 1) {
            const norm = (entry.timeData[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const vol = shapeVoiceAmplitude(Math.sqrt(sumSq / entry.timeData.length));
          if (vol > peakVol) peakVol = vol;

          entry.analyser.getByteFrequencyData(entry.freqData);
          const bands = extractVoiceBandsFromFft(entry.freqData, sampleRate);
          for (let b = 0; b < WAVE_BAND_COUNT; b += 1) {
            if (bands[b] > peakBands[b]) peakBands[b] = bands[b];
          }
        } catch {
          // ignore
        }
      }

      smoothed = stepWaveEnvelope(smoothed, peakVol, 0.032);
      for (let b = 0; b < WAVE_BAND_COUNT; b += 1) {
        smoothedBands[b] = stepWaveEnvelope(smoothedBands[b], peakBands[b], 0.032);
      }
      onVolume(smoothed, smoothedBands.slice());
    }, 32);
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
        analyser.smoothingTimeConstant = 0.52;
        source.connect(analyser);
        analysers.push({
          analyser,
          timeData: new Uint8Array(analyser.fftSize),
          freqData: new Uint8Array(analyser.frequencyBinCount),
        });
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
      onVolume(0, new Array<number>(WAVE_BAND_COUNT).fill(0));
      if (ctx) {
        const toClose = ctx;
        ctx = null;
        void toClose.close?.().catch(() => {});
      }
    },
  };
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

function createGatedMicStream(
  rawStream: MinimalMediaStream,
  mode: NoiseGateMode,
): { stream: MinimalMediaStream; close: () => void } {
  if (mode === "standard" || typeof AudioContext === "undefined") {
    return { stream: rawStream, close: () => {} };
  }
  let ctx: any = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let outStream: MinimalMediaStream | null = null;
  try {
    ctx = new AudioContext();
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    if (typeof ctx.createMediaStreamDestination !== "function") {
      void ctx.close?.().catch(() => {});
      return { stream: rawStream, close: () => {} };
    }
    const source = ctx.createMediaStreamSource(rawStream);
    const highPass = ctx.createBiquadFilter();
    highPass.type = "highpass";
    highPass.frequency.value = 115;
    highPass.Q.value = 0.7;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.25;

    const gateGain = ctx.createGain();
    gateGain.gain.value = 0;

    const dest = ctx.createMediaStreamDestination();
    source.connect(highPass);
    highPass.connect(analyser);
    highPass.connect(gateGain);
    gateGain.connect(dest);

    const gate = new NoiseGateProcessor(mode);
    const buf = new Uint8Array(analyser.fftSize);
    timer = setInterval(() => {
      try {
        analyser.getByteTimeDomainData(buf);
        let sumSq = 0;
        for (let i = 0; i < buf.length; i += 1) {
          const norm = (buf[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / buf.length);
        const targetGain = gate.step(rms, Date.now());
        const tau = targetGain > 0 ? 0.012 : 0.045;
        gateGain.gain.setTargetAtTime(targetGain, ctx.currentTime, tau);
      } catch {
        // ignore transient audio frame error
      }
    }, 16);

    outStream = dest.stream as MinimalMediaStream;
    return {
      stream: outStream,
      close: () => {
        if (timer !== null) {
          clearInterval(timer);
          timer = null;
        }
        stopMediaStream(outStream);
        outStream = null;
        if (ctx) {
          const c = ctx;
          ctx = null;
          void c.close?.().catch(() => {});
        }
      },
    };
  } catch {
    if (timer !== null) clearInterval(timer);
    if (ctx) void ctx.close?.().catch(() => {});
    return { stream: rawStream, close: () => {} };
  }
}

export function createWebVoiceRuntimeDriver(): VoiceRuntimeDriver {
  return {
    isSupported: isWebAudioSupported,

    async startWebRtcVoice(opts): Promise<ActiveVoiceDriverHandle> {
      if (!isWebAudioSupported() || !navigator?.mediaDevices || !RTCPeerConnection) {
        throw new Error("WebRTC audio is only available on Paseo Desktop or Web.");
      }

      const noiseMode: NoiseGateMode = opts.noiseProtection ?? "office";
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: noiseMode === "standard",
        },
      });

      const gatedMic = createGatedMicStream(micStream, noiseMode);
      const meter = createStreamVolumeMonitor(opts.onVolume);
      meter.addStream(gatedMic.stream);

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
        gatedMic.close();
        stopMediaStream(micStream);
      };

      for (const track of gatedMic.stream.getAudioTracks()) {
        pc.addTrack(track, gatedMic.stream);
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
          type === "response.audio_transcript.delta" ||
          type === "response.output_text.delta" ||
          type === "response.text.delta"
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
            opts.onTranscript({
              role: "assistant",
              itemId: String(msg.item_id ?? msg.response_id ?? "assistant"),
              text: finalText,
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
          for (const track of gatedMic.stream.getAudioTracks()) {
            track.enabled = !muted;
          }
          if (muted) opts.onVolume?.(0, new Array<number>(WAVE_BAND_COUNT).fill(0));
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

      const noiseMode: NoiseGateMode = opts.noiseProtection ?? "office";
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: noiseMode === "standard",
        },
      });

      const gatedMic = createGatedMicStream(micStream, noiseMode);
      const meter = createStreamVolumeMonitor(opts.onVolume);
      meter.addStream(gatedMic.stream);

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
        gatedMic.close();
        stopMediaStream(micStream);
      };

      for (const track of gatedMic.stream.getAudioTracks()) {
        pc.addTrack(track, gatedMic.stream);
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

      const noiseMode: NoiseGateMode = opts.noiseProtection ?? "office";
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: noiseMode === "standard",
        },
      });

      const ctx = new AudioContext({ sampleRate: 24000 });
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }

      const sourceNode = ctx.createMediaStreamSource(micStream);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      const wsGate = new NoiseGateProcessor(noiseMode);
      const zeroBands = new Array<number>(WAVE_BAND_COUNT).fill(0);
      let muted = false;
      let closed = false;
      let captureNode: any = null;
      let workletUrl: string | null = null;
      let pendingSamples: number[] = [];
      const CHUNK_SAMPLES_24K = 2400; // 100ms at 24kHz

      const handleFloatChunk = (chunk: Float32Array) => {
        if (closed) return;
        if (muted || opts.shouldSuppressUplink()) {
          if (muted) opts.onVolume?.(0, zeroBands);
          return;
        }
        let sumSq = 0;
        for (let i = 0; i < chunk.length; i += 1) {
          sumSq += chunk[i] * chunk[i];
        }
        const rms = chunk.length > 0 ? Math.sqrt(sumSq / chunk.length) : 0;
        const gateGain = wsGate.step(rms, Date.now());
        let effectiveChunk = chunk;
        if (gateGain === 0) {
          effectiveChunk = new Float32Array(chunk.length);
          opts.onVolume?.(0, zeroBands);
        } else {
          const { volume, bands } = extractVoiceBandsFromPcm(chunk);
          opts.onVolume?.(volume, bands);
        }
        const pcm = downsampleFloat32ToInt16(effectiveChunk, ctx.sampleRate, 24000);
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
        const { volume, bands } = extractVoiceBandsFromPcm(floats);
        opts.onVolume?.(volume, bands);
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
  let style = document.getElementById(OVERLAY_STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = OVERLAY_STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = `
    @keyframes paseo-rt-spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
    @keyframes paseo-rt-pulse {
      0%, 100% { transform: scaleY(1); }
      50% { transform: scaleY(1.22); }
    }
    @keyframes paseo-rt-rec-dot {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.4; transform: scale(0.82); }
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
      width: 18px;
      height: 18px;
      border-radius: 9999px;
      border: 2px solid rgba(148,163,184,0.3);
      border-top-color: currentColor;
      animation: paseo-rt-spin 700ms linear infinite;
    }
    .paseo-rt-scroll {
      scrollbar-width: none;
      -ms-overflow-style: none;
    }
    .paseo-rt-scroll::-webkit-scrollbar {
      display: none;
    }
  `;
}

const SVG_X = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
const SVG_PENCIL = `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/></svg>`;
const SVG_ARROW_UP = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>`;
const SVG_MIC = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>`;
const SVG_MIC_OFF = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><line x1="2" x2="22" y1="2" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" x2="12" y1="19" y2="22"/></svg>`;
const SVG_STOP_SQUARE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect width="16" height="16" x="4" y="4" rx="2.5"/></svg>`;
const SVG_AUDIO_LINES = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 10v3"/><path d="M6 6v11"/><path d="M10 3v18"/><path d="M14 8v7"/><path d="M18 5v13"/><path d="M22 10v3"/></svg>`;

function formatDuration(startedAt: number | null): string {
  if (!startedAt) return "00:00";
  const elapsed = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const mins = Math.floor(elapsed / 60);
  const secs = elapsed % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "").trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return `rgba(148, 163, 184, ${alpha})`;
}

function isLightColor(color: string): boolean {
  const s = color.trim();
  let r = 0;
  let g = 0;
  let b = 0;
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      r = parseInt(hex[0] + hex[0], 16);
      g = parseInt(hex[1] + hex[1], 16);
      b = parseInt(hex[2] + hex[2], 16);
    } else if (hex.length >= 6) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    } else {
      return false;
    }
  } else {
    const m = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (!m) return false;
    r = Number(m[1]);
    g = Number(m[2]);
    b = Number(m[3]);
  }
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.62;
}

export interface NativeComposerOverlayController {
  setAnchor(anchorEl: unknown): void;
  reposition(): void;
  setSuppressed(suppressed: boolean): void;
  setTheme(colors: PluginTheme["colors"]): void;
  render(snapshot: VoiceStoreSnapshot): void;
  setVolume(volume: number, bands?: readonly number[]): void;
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
  let timerEl: MinimalDomElement | null = null;
  let previewEl: MinimalDomElement | null = null;
  let dictationCenterEl: MinimalDomElement | null = null;
  let dictationDotEl: MinimalDomElement | null = null;
  let dictationRightEl: MinimalDomElement | null = null;
  let dictationActionsMode: "" | "busy" | "ready" = "";
  let voiceCenterEl: MinimalDomElement | null = null;
  let voiceCaptionEl: MinimalDomElement | null = null;
  let voiceMuteBtnEl: MinimalDomElement | null = null;
  let voiceStopBtnEl: MinimalDomElement | null = null;
  let lastCaptionItemId: string | null = null;
  let captionAutoFollow = true;
  let programmaticCaptionScroll = false;
  let waveCanvasEl: MinimalCanvasElement | null = null;
  let waveCtx: MinimalCanvas2dContext | null = null;
  let waveWidth = 180;
  let waveHeight = 76;
  let waveMode: "live" | "connecting" | "muted" = "live";
  let waveRafId: number | null = null;
  let waveTimerId: ReturnType<typeof setInterval> | null = null;
  let waveLastFrameMs = 0;
  let wavePhase = 0;
  let targetVolume = 0;
  const targetBands = new Array<number>(WAVE_BAND_COUNT).fill(0);
  let displayVolume = 0;
  const displayBands = new Array<number>(WAVE_BAND_COUNT).fill(0);
  let resizeObserver: { observe(el: MinimalDomElement): void; disconnect(): void } | null = null;
  let durationInterval: ReturnType<typeof setInterval> | null = null;
  let keydownAttached = false;
  let currentMode: "none" | "dictation" | "voice" | "error" | "notice" = "none";
  let renderedKey = "";
  let suppressed = false;
  let lastSnapshot: VoiceStoreSnapshot | null = null;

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

  const stopWaveLoop = () => {
    if (waveRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(waveRafId);
      waveRafId = null;
    }
    if (waveTimerId !== null) {
      clearInterval(waveTimerId);
      waveTimerId = null;
    }
    waveCanvasEl = null;
    waveCtx = null;
    waveLastFrameMs = 0;
  };

  const unmount = () => {
    stopWaveLoop();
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
    timerEl = null;
    previewEl = null;
    dictationCenterEl = null;
    dictationDotEl = null;
    dictationRightEl = null;
    dictationActionsMode = "";
    voiceCenterEl = null;
    voiceCaptionEl = null;
    voiceMuteBtnEl = null;
    voiceStopBtnEl = null;
    lastCaptionItemId = null;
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
        overflow: "hidden",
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

  const AURORA_WAVE_SPECS = [
    { c0: "#7c3aed", c1: "#6366f1", glow: "rgba(124, 58, 237, 0.75)", freq: 1.35, speed: 1.9, scale: 0.94, offset: 0.2 },
    { c0: "#06b6d4", c1: "#38bdf8", glow: "rgba(6, 182, 212, 0.8)", freq: 1.85, speed: -2.4, scale: 1.0, offset: 1.4 },
    { c0: "#ec4899", c1: "#f43f5e", glow: "rgba(236, 72, 153, 0.85)", freq: 2.25, speed: 2.9, scale: 1.14, offset: 2.6 },
    { c0: "#f97316", c1: "#facc15", glow: "rgba(250, 204, 21, 0.78)", freq: 2.8, speed: -3.3, scale: 0.9, offset: 3.9 },
    { c0: "#10b981", c1: "#2dd4bf", glow: "rgba(45, 212, 191, 0.75)", freq: 3.4, speed: 3.8, scale: 0.78, offset: 5.1 },
  ] as const;

  const drawWaveFrame = (nowMs: number) => {
    if (!waveCtx || !waveCanvasEl) return;
    const dt = waveLastFrameMs > 0 ? Math.min(0.05, Math.max(0.008, (nowMs - waveLastFrameMs) / 1000)) : 0.016;
    waveLastFrameMs = nowMs;

    const isMuted = waveMode === "muted";
    const isConnecting = waveMode === "connecting";
    const lightSurface = isLightColor(colors.surface1);

    const goalVol = isMuted ? 0 : isConnecting ? 0.14 : targetVolume;
    displayVolume = stepWaveEnvelope(displayVolume, goalVol, dt);
    for (let i = 0; i < WAVE_BAND_COUNT; i += 1) {
      const connectPulse = isConnecting
        ? 0.12 + 0.1 * Math.sin(wavePhase * 1.9 + i * 1.05)
        : targetBands[i];
      const goalBand = isMuted ? 0 : connectPulse;
      displayBands[i] = stepWaveEnvelope(displayBands[i], goalBand, dt);
    }

    const speedBoost = isMuted ? 0.15 : isConnecting ? 1.15 : 0.48 + displayVolume * 2.3;
    wavePhase += dt * speedBoost;

    const dpr = Math.min(2, window?.devicePixelRatio ?? 1);
    const targetPxW = Math.round(waveWidth * dpr);
    const targetPxH = Math.round(waveHeight * dpr);
    if (waveCanvasEl.width !== targetPxW || waveCanvasEl.height !== targetPxH) {
      waveCanvasEl.width = targetPxW;
      waveCanvasEl.height = targetPxH;
    }

    const ctx = waveCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, waveWidth, waveHeight);

    const midY = waveHeight / 2;
    // Keep max vertical excursion + shadowBlur comfortably inside canvas bounds (zero edge clipping).
    const maxAmp = waveHeight * 0.25;

    if (isMuted && displayVolume < 0.01) {
      ctx.save();
      ctx.globalCompositeOperation = "source-over";
      const muteGrad = ctx.createLinearGradient(0, midY, waveWidth, midY);
      muteGrad.addColorStop(0, "rgba(156,163,175,0)");
      muteGrad.addColorStop(0.25, "rgba(156,163,175,0.42)");
      muteGrad.addColorStop(0.5, "rgba(156,163,175,0.58)");
      muteGrad.addColorStop(0.75, "rgba(156,163,175,0.42)");
      muteGrad.addColorStop(1, "rgba(156,163,175,0)");
      ctx.strokeStyle = muteGrad;
      ctx.lineWidth = 1.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(14, midY);
      ctx.lineTo(waveWidth - 14, midY);
      ctx.stroke();
      ctx.restore();
      return;
    }

    // Soft dynamic aurora backlight halo strictly contained within canvas height/width.
    if (displayVolume > 0.02) {
      ctx.save();
      const haloRadius = Math.min(waveWidth * 0.42, waveHeight * 0.44);
      const halo = ctx.createRadialGradient(
        waveWidth * 0.5,
        midY,
        2,
        waveWidth * 0.5,
        midY,
        haloRadius,
      );
      if (lightSurface) {
        halo.addColorStop(0, `rgba(124, 58, 237, ${(0.04 + displayVolume * 0.1).toFixed(3)})`);
        halo.addColorStop(0.55, `rgba(6, 182, 212, ${(0.02 + displayVolume * 0.07).toFixed(3)})`);
        halo.addColorStop(1, "rgba(6, 182, 212, 0)");
      } else {
        halo.addColorStop(0, `rgba(236, 72, 153, ${(0.05 + displayVolume * 0.18).toFixed(3)})`);
        halo.addColorStop(0.55, `rgba(56, 189, 248, ${(0.03 + displayVolume * 0.11).toFixed(3)})`);
        halo.addColorStop(1, "rgba(56, 189, 248, 0)");
      }
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(waveWidth, 0);
      ctx.lineTo(waveWidth, waveHeight);
      ctx.lineTo(0, waveHeight);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    const specs = AURORA_WAVE_SPECS;
    const steps = Math.max(48, Math.round(waveWidth / 2.6));

    ctx.save();
    ctx.globalCompositeOperation = lightSurface ? "source-over" : "lighter";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i];
      const bandEnergy = displayBands[i] ?? displayVolume;
      const energy = Math.min(1, displayVolume * 0.48 + bandEnergy * 0.56);
      const idleBreath = isConnecting
        ? 3.2 + 2.2 * Math.sin(wavePhase * 1.6 + spec.offset)
        : 1.45 + 0.65 * Math.sin(wavePhase * 1.1 + spec.offset);
      const amp = (idleBreath + energy * maxAmp * spec.scale) * (isMuted ? 0.2 : 1);
      const phase = wavePhase * spec.speed + spec.offset;

      // Fade to transparent SAME hue (never rgba(0,0,0,0)) so outer wave tips stay clean without dark smudges.
      const edgeTransparent = hexToRgba(spec.c0, 0);
      const grad = ctx.createLinearGradient(0, midY, waveWidth, midY);
      grad.addColorStop(0, edgeTransparent);
      grad.addColorStop(0.18, spec.c0);
      grad.addColorStop(0.5, spec.c1);
      grad.addColorStop(0.82, spec.c0);
      grad.addColorStop(1, edgeTransparent);

      // Translucent symmetric aurora ribbon fill
      if (energy > 0.03) {
        ctx.save();
        ctx.globalAlpha = lightSurface
          ? Math.min(0.22, 0.05 + energy * 0.16)
          : Math.min(0.32, 0.07 + energy * 0.22);
        ctx.fillStyle = grad;
        ctx.beginPath();
        for (let s = 0; s <= steps; s += 1) {
          const u = s / steps;
          const x = u * waveWidth;
          const env = Math.pow(Math.sin(Math.PI * u), 1.85);
          const wave =
            Math.sin(u * spec.freq * Math.PI * 2 + phase) +
            0.34 * Math.sin(u * spec.freq * Math.PI * 3.7 - phase * 1.25);
          const y = midY + wave * env * amp * 0.78;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        for (let s = steps; s >= 0; s -= 1) {
          const u = s / steps;
          const x = u * waveWidth;
          const env = Math.pow(Math.sin(Math.PI * u), 1.85);
          const wave =
            Math.sin(u * spec.freq * Math.PI * 2 + phase) +
            0.34 * Math.sin(u * spec.freq * Math.PI * 3.7 - phase * 1.25);
          const y = midY - wave * env * amp * 0.55;
          ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Luminous glowing wave stroke
      ctx.save();
      ctx.globalAlpha = lightSurface
        ? Math.min(0.95, 0.62 + energy * 0.35)
        : Math.min(1, 0.52 + energy * 0.48);
      ctx.strokeStyle = grad;
      ctx.shadowColor = spec.glow;
      ctx.shadowBlur = lightSurface ? 2 + energy * 6 : 4 + energy * 12;
      ctx.lineWidth = 1.65 + energy * 1.35;
      ctx.beginPath();
      for (let s = 0; s <= steps; s += 1) {
        const u = s / steps;
        const x = u * waveWidth;
        const env = Math.pow(Math.sin(Math.PI * u), 1.85);
        const wave =
          Math.sin(u * spec.freq * Math.PI * 2 + phase) +
          0.34 * Math.sin(u * spec.freq * Math.PI * 3.7 - phase * 1.25);
        const y = midY + wave * env * amp;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Crisp prism white core thread when speaking strongly on dark themes
    if (!lightSurface && displayVolume > 0.08 && !isMuted) {
      ctx.save();
      ctx.globalAlpha = Math.min(0.75, displayVolume * 0.72);
      const coreGrad = ctx.createLinearGradient(0, midY, waveWidth, midY);
      coreGrad.addColorStop(0, "rgba(255,255,255,0)");
      coreGrad.addColorStop(0.25, "rgba(255,255,255,0.85)");
      coreGrad.addColorStop(0.5, "rgba(255,255,255,1)");
      coreGrad.addColorStop(0.75, "rgba(255,255,255,0.85)");
      coreGrad.addColorStop(1, "rgba(255,255,255,0)");
      ctx.strokeStyle = coreGrad;
      ctx.lineWidth = 1.3;
      ctx.shadowColor = "rgba(255,255,255,0.85)";
      ctx.shadowBlur = 8;
      ctx.beginPath();
      const coreAmp = displayVolume * maxAmp * 0.62;
      for (let s = 0; s <= steps; s += 1) {
        const u = s / steps;
        const x = u * waveWidth;
        const env = Math.pow(Math.sin(Math.PI * u), 2.1);
        const y = midY + Math.sin(u * 2.1 * Math.PI * 2 + wavePhase * 2.7) * env * coreAmp;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  };

  const startWaveLoop = () => {
    if (waveRafId !== null || waveTimerId !== null) return;
    if (typeof requestAnimationFrame === "function") {
      const tick = (t: number) => {
        if (!waveCtx || !waveCanvasEl) {
          waveRafId = null;
          return;
        }
        drawWaveFrame(t);
        waveRafId = requestAnimationFrame(tick);
      };
      waveRafId = requestAnimationFrame(tick);
    } else {
      waveTimerId = setInterval(() => {
        drawWaveFrame(Date.now());
      }, 33);
    }
  };

  const setWaveSize = (w: number, h: number) => {
    if (waveWidth === w && waveHeight === h) return;
    waveWidth = w;
    waveHeight = h;
    if (waveCanvasEl) {
      waveCanvasEl.style.width = `${w}px`;
      waveCanvasEl.style.height = `${h}px`;
    }
  };

  const createWaveElement = (
    width: number,
    height: number,
  ): MinimalDomElement => {
    stopWaveLoop();
    waveWidth = width;
    waveHeight = height;

    const canvas = document!.createElement("canvas") as MinimalCanvasElement;
    const featherMask =
      "radial-gradient(ellipse 90% 82% at 50% 50%, #000 54%, transparent 100%)";
    Object.assign(canvas.style, {
      width: `${width}px`,
      height: `${height}px`,
      display: "block",
      flexShrink: "0",
      transition: "width 180ms ease",
      maskImage: featherMask,
      webkitMaskImage: featherMask,
    });
    const ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (ctx) {
      waveCanvasEl = canvas;
      waveCtx = ctx;
      startWaveLoop();
      return canvas;
    }

    // Minimal fallback if canvas 2d context is unavailable
    const fallback = document!.createElement("div");
    Object.assign(fallback.style, {
      width: `${width}px`,
      height: `${height}px`,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      gap: "6px",
      flexShrink: "0",
    });
    for (const c of ["#7c3aed", "#06b6d4", "#ec4899", "#f97316", "#10b981"]) {
      const dot = document!.createElement("div");
      Object.assign(dot.style, {
        width: "7px",
        height: "16px",
        borderRadius: "4px",
        backgroundColor: c,
      });
      fallback.appendChild(dot);
    }
    return fallback;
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
      const nextKey = "dictation";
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
        stopWaveLoop();
        rootEl.innerHTML = "";
        timerEl = null;
        previewEl = null;
        dictationCenterEl = null;
        dictationDotEl = null;
        dictationRightEl = null;
        dictationActionsMode = "";
        voiceCenterEl = null;
        voiceCaptionEl = null;
        voiceMuteBtnEl = null;
        voiceStopBtnEl = null;
        lastCaptionItemId = null;

        rootEl.style.backgroundColor = colors.surface1;
        rootEl.style.border = `1px solid ${colors.border}`;
        rootEl.style.color = colors.foreground;
        rootEl.style.boxShadow = isLightColor(colors.surface1)
          ? "0 6px 20px rgba(0,0,0,0.12)"
          : "0 8px 28px rgba(0,0,0,0.28)";

        // Left: Cancel (X) button inside a symmetric 96px slot so the center wave+timer sits dead-center
        const left = document!.createElement("div");
        Object.assign(left.style, {
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-start",
          width: "96px",
          flexShrink: "0",
        });
        const cancelBtn = makeCircleButton({
          size: 44,
          bg: colors.surface0,
          color: colors.foregroundMuted,
          border: `1px solid ${colors.border}`,
          svg: SVG_X,
          title: "Cancel dictation (Esc)",
          onClick: actions.onCancelDictation,
        });
        left.appendChild(cancelBtn);
        rootEl.appendChild(left);

        // Center: Seamless aurora wave + subtle recording indicator & timer + live scrolling preview
        dictationCenterEl = document!.createElement("div");
        Object.assign(dictationCenterEl.style, {
          flex: "1",
          minWidth: "0",
          height: "100%",
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: "14px",
        });

        dictationCenterEl.appendChild(createWaveElement(188, 68));

        const statusCluster = document!.createElement("div");
        Object.assign(statusCluster.style, {
          display: "inline-flex",
          flexDirection: "row",
          alignItems: "center",
          gap: "7px",
          flexShrink: "0",
        });

        dictationDotEl = document!.createElement("span");
        Object.assign(dictationDotEl.style, {
          width: "6px",
          height: "6px",
          borderRadius: "9999px",
          flexShrink: "0",
          backgroundColor: colors.foregroundMuted,
        });
        statusCluster.appendChild(dictationDotEl);

        timerEl = document!.createElement("span");
        Object.assign(timerEl.style, {
          fontSize: "14px",
          fontWeight: "500",
          fontVariantNumeric: "tabular-nums",
          letterSpacing: "0.02em",
          color: colors.foreground,
        });
        statusCluster.appendChild(timerEl);
        dictationCenterEl.appendChild(statusCluster);

        previewEl = document!.createElement("div");
        previewEl.setAttribute("class", "paseo-rt-scroll");
        Object.assign(previewEl.style, {
          flex: "1",
          minWidth: "0",
          overflowX: "auto",
          overflowY: "hidden",
          whiteSpace: "nowrap",
          fontSize: "13px",
          color: colors.foregroundMuted,
          display: "none",
        });
        dictationCenterEl.appendChild(previewEl);
        rootEl.appendChild(dictationCenterEl);

        // Right: Insert (Pencil) + Send (ArrowUp) container updated in place without restarting canvas
        dictationRightEl = document!.createElement("div");
        Object.assign(dictationRightEl.style, {
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: "8px",
          width: "96px",
          flexShrink: "0",
        });
        rootEl.appendChild(dictationRightEl);
      }

      const isBusy =
        snap.dictationStatus === "connecting" || snap.dictationStatus === "committing";
      const desiredActionsMode = isBusy ? "busy" : "ready";
      if (dictationRightEl && dictationActionsMode !== desiredActionsMode) {
        dictationActionsMode = desiredActionsMode;
        dictationRightEl.innerHTML = "";
        if (isBusy) {
          const spinWrap = document!.createElement("div");
          Object.assign(spinWrap.style, {
            width: "44px",
            height: "44px",
            borderRadius: "9999px",
            backgroundColor: colors.surface0,
            border: `1px solid ${colors.border}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: colors.foregroundMuted,
          });
          const spinner = document!.createElement("div");
          spinner.setAttribute("class", "paseo-rt-spinner");
          spinWrap.appendChild(spinner);
          dictationRightEl.appendChild(spinWrap);
        } else {
          dictationRightEl.appendChild(
            makeCircleButton({
              size: 44,
              bg: colors.surface2,
              color: colors.foreground,
              border: `1px solid ${colors.border}`,
              svg: SVG_PENCIL,
              title: "Insert into composer (Enter)",
              onClick: () => actions.onAcceptDictation(false),
            }),
          );
          dictationRightEl.appendChild(
            makeCircleButton({
              size: 44,
              bg: colors.accent,
              color: colors.accentForeground,
              svg: SVG_ARROW_UP,
              title: "Insert and send",
              onClick: () => actions.onAcceptDictation(true),
            }),
          );
        }
      }

      if (snap.dictationStatus === "listening") {
        if (durationInterval === null) {
          durationInterval = setInterval(() => {
            if (timerEl && lastSnapshot?.dictationStartedAt) {
              timerEl.textContent = formatDuration(lastSnapshot.dictationStartedAt);
            }
          }, 500);
        }
      } else if (durationInterval !== null) {
        clearInterval(durationInterval);
        durationInterval = null;
      }

      if (dictationDotEl) {
        if (snap.dictationStatus === "listening") {
          dictationDotEl.style.backgroundColor = "#ef4444";
          dictationDotEl.style.boxShadow = "0 0 8px rgba(239, 68, 68, 0.55)";
          dictationDotEl.style.animation = "paseo-rt-rec-dot 1.4s ease-in-out infinite";
        } else {
          dictationDotEl.style.backgroundColor = colors.foregroundMuted;
          dictationDotEl.style.boxShadow = "none";
          dictationDotEl.style.animation = "none";
        }
      }

      if (timerEl) {
        timerEl.textContent =
          snap.dictationStatus === "connecting"
            ? "Connecting..."
            : snap.dictationStatus === "committing"
              ? "Transcribing..."
              : formatDuration(snap.dictationStartedAt);
        timerEl.style.color =
          snap.dictationStatus === "listening" ? colors.foreground : colors.foregroundMuted;
      }
      if (previewEl) {
        if (snap.dictationPreview) {
          previewEl.textContent = snap.dictationPreview;
          previewEl.style.display = "block";
          if (dictationCenterEl) dictationCenterEl.style.justifyContent = "flex-start";
          setWaveSize(132, 68);
          if (previewEl.scrollWidth > previewEl.clientWidth + 2) {
            previewEl.scrollLeft = previewEl.scrollWidth;
            const leftFade = "linear-gradient(to right, transparent 0%, #000 10%, #000 100%)";
            previewEl.style.maskImage = leftFade;
            previewEl.style.webkitMaskImage = leftFade;
          } else {
            previewEl.style.maskImage = "none";
            previewEl.style.webkitMaskImage = "none";
          }
        } else {
          previewEl.textContent = "";
          previewEl.style.display = "none";
          if (dictationCenterEl) dictationCenterEl.style.justifyContent = "center";
          setWaveSize(188, 68);
        }
      }

      waveMode = snap.dictationStatus === "listening" ? "live" : "connecting";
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
      const nextKey = "voice";
      currentMode = "voice";

      if (renderedKey !== nextKey) {
        renderedKey = nextKey;
        stopWaveLoop();
        rootEl.innerHTML = "";
        timerEl = null;
        previewEl = null;
        dictationCenterEl = null;
        dictationDotEl = null;
        dictationRightEl = null;
        dictationActionsMode = "";
        voiceCenterEl = null;
        voiceCaptionEl = null;
        voiceMuteBtnEl = null;
        voiceStopBtnEl = null;
        lastCaptionItemId = null;

        rootEl.style.backgroundColor = colors.surface1;
        rootEl.style.border = `1px solid ${colors.border}`;
        rootEl.style.color = colors.foreground;
        rootEl.style.boxShadow = isLightColor(colors.surface1)
          ? "0 6px 20px rgba(0,0,0,0.12)"
          : "0 8px 28px rgba(0,0,0,0.28)";

        // Center: Borderless 60fps audio-reactive aurora wave + auto-scrolling live caption
        voiceCenterEl = document!.createElement("div");
        Object.assign(voiceCenterEl.style, {
          flex: "1",
          minWidth: "0",
          height: "100%",
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: "12px",
        });

        voiceCenterEl.appendChild(createWaveElement(260, 76));

        voiceCaptionEl = document!.createElement("div");
        voiceCaptionEl.setAttribute("class", "paseo-rt-scroll");
        Object.assign(voiceCaptionEl.style, {
          flex: "1",
          minWidth: "0",
          maxHeight: "56px",
          overflowY: "auto",
          overflowX: "hidden",
          fontSize: "13px",
          lineHeight: "1.45",
          color: colors.foregroundMuted,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          padding: "2px 6px 2px 0",
          display: "none",
        });
        voiceCaptionEl.addEventListener("scroll", () => {
          if (programmaticCaptionScroll || !voiceCaptionEl) return;
          const distFromBottom =
            voiceCaptionEl.scrollHeight - voiceCaptionEl.scrollTop - voiceCaptionEl.clientHeight;
          captionAutoFollow = distFromBottom < 20;
        });
        voiceCenterEl.appendChild(voiceCaptionEl);

        rootEl.appendChild(voiceCenterEl);

        // Right: Mute (44x44) + Stop (44x44 red square) — exact Paseo RealtimeVoiceOverlay controls
        const right = document!.createElement("div");
        Object.assign(right.style, {
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          gap: "8px",
          flexShrink: "0",
        });

        voiceMuteBtnEl = makeCircleButton({
          size: 44,
          bg: colors.surface0,
          color: colors.foreground,
          border: `1px solid ${colors.border}`,
          svg: SVG_MIC,
          title: "Mute",
          onClick: actions.onToggleMute,
        });
        right.appendChild(voiceMuteBtnEl);

        voiceStopBtnEl = makeCircleButton({
          size: 44,
          bg: "#dc2626",
          color: "#ffffff",
          border: "1px solid #991b1b",
          svg: SVG_STOP_SQUARE,
          title: "End voice call",
          onClick: actions.onStopCall,
        });
        right.appendChild(voiceStopBtnEl);

        rootEl.appendChild(right);
      }

      if (voiceMuteBtnEl) {
        const connecting = snap.callStatus === "connecting";
        voiceMuteBtnEl.style.backgroundColor = snap.muted ? "#dc2626" : colors.surface0;
        voiceMuteBtnEl.style.color = snap.muted ? "#ffffff" : colors.foreground;
        voiceMuteBtnEl.style.border = `1px solid ${snap.muted ? "#991b1b" : colors.border}`;
        voiceMuteBtnEl.style.opacity = connecting ? "0.45" : "1";
        voiceMuteBtnEl.disabled = connecting;
        const desiredMuteSvg = snap.muted ? SVG_MIC_OFF : SVG_MIC;
        if (voiceMuteBtnEl.innerHTML !== desiredMuteSvg) {
          voiceMuteBtnEl.innerHTML = desiredMuteSvg;
        }
        const muteTitle = snap.muted ? "Unmute" : "Mute";
        voiceMuteBtnEl.title = muteTitle;
        voiceMuteBtnEl.setAttribute("aria-label", muteTitle);
      }

      if (voiceStopBtnEl) {
        const desiredStopSvg =
          snap.callStatus === "connecting"
            ? `<div class="paseo-rt-spinner"></div>`
            : SVG_STOP_SQUARE;
        if (voiceStopBtnEl.innerHTML !== desiredStopSvg) {
          voiceStopBtnEl.innerHTML = desiredStopSvg;
        }
      }

      if (voiceCaptionEl) {
        const live = snap.liveCaption;
        const toolLabel = formatToolActivityLabel(snap.activeTool);
        const itemId = toolLabel
          ? `tool:${snap.activeTool}`
          : live
            ? `${live.role}:${live.itemId}`
            : null;
        const lineText =
          snap.callStatus === "connecting"
            ? ""
            : toolLabel || live?.text || "";
        if (lineText) {
          const isNewItem = itemId !== lastCaptionItemId;
          lastCaptionItemId = itemId;
          if (isNewItem) {
            captionAutoFollow = true;
          }
          voiceCaptionEl.textContent = lineText;
          voiceCaptionEl.style.display = "block";
          if (voiceCenterEl) voiceCenterEl.style.justifyContent = "flex-start";
          setWaveSize(184, 76);

          const syncCaptionScroll = () => {
            if (!voiceCaptionEl) return;
            const overflowing = voiceCaptionEl.scrollHeight > voiceCaptionEl.clientHeight + 2;
            if (overflowing) {
              if (captionAutoFollow) {
                programmaticCaptionScroll = true;
                voiceCaptionEl.scrollTop = voiceCaptionEl.scrollHeight;
                setTimeout(() => {
                  programmaticCaptionScroll = false;
                }, 0);
              }
              const topFade = "linear-gradient(to bottom, transparent 0%, #000 22%, #000 100%)";
              voiceCaptionEl.style.maskImage = topFade;
              voiceCaptionEl.style.webkitMaskImage = topFade;
            } else {
              voiceCaptionEl.style.maskImage = "none";
              voiceCaptionEl.style.webkitMaskImage = "none";
              voiceCaptionEl.scrollTop = 0;
            }
          };
          syncCaptionScroll();
          if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(syncCaptionScroll);
          }
        } else {
          lastCaptionItemId = null;
          captionAutoFollow = true;
          voiceCaptionEl.textContent = "";
          voiceCaptionEl.style.display = "none";
          if (voiceCenterEl) voiceCenterEl.style.justifyContent = "center";
          setWaveSize(260, 76);
        }
      }

      waveMode =
        snap.callStatus === "connecting"
          ? "connecting"
          : snap.muted
            ? "muted"
            : "live";
      return;
    }

    if (isNotice) {
      const nextNoticeKey = `notice:${snap.disconnectNotice ?? ""}`;
      currentMode = "notice";
      if (renderedKey === nextNoticeKey) return;
      renderedKey = nextNoticeKey;
      stopWaveLoop();
      rootEl.innerHTML = "";
      timerEl = null;
      previewEl = null;
      dictationCenterEl = null;
      dictationDotEl = null;
      dictationRightEl = null;
      dictationActionsMode = "";
      voiceCaptionEl = null;

      rootEl.style.backgroundColor = colors.surface1;
      rootEl.style.border = `1px solid ${colors.border}`;
      rootEl.style.color = colors.foreground;
      rootEl.style.boxShadow = isLightColor(colors.surface1)
        ? "0 6px 20px rgba(0,0,0,0.12)"
        : "0 8px 28px rgba(0,0,0,0.28)";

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
    stopWaveLoop();
    rootEl.innerHTML = "";
    timerEl = null;
    previewEl = null;
    dictationCenterEl = null;
    dictationDotEl = null;
    dictationRightEl = null;
    dictationActionsMode = "";
    voiceCaptionEl = null;

    rootEl.style.backgroundColor = colors.surface1;
    rootEl.style.border = `1px solid ${colors.statusDanger}`;
    rootEl.style.color = colors.foreground;
    rootEl.style.boxShadow = isLightColor(colors.surface1)
      ? "0 6px 20px rgba(0,0,0,0.12)"
      : "0 8px 28px rgba(0,0,0,0.28)";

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
    setVolume(volume: number, bands?: readonly number[]) {
      targetVolume = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0));
      if (bands && bands.length >= WAVE_BAND_COUNT) {
        for (let i = 0; i < WAVE_BAND_COUNT; i += 1) {
          const v = bands[i];
          targetBands[i] = Math.max(0, Math.min(1, Number.isFinite(v) ? v : targetVolume));
        }
      } else {
        for (let i = 0; i < WAVE_BAND_COUNT; i += 1) {
          targetBands[i] = targetVolume;
        }
      }
    },
    destroy: unmount,
  };
}

export interface RunningVoiceSlotController {
  setTheme(colors: PluginTheme["colors"]): void;
  setSuppressed(suppressed: boolean): void;
  sync(): void;
  destroy(): void;
}

/**
 * When a Paseo coding agent is actively running, Paseo replaces the bottom-right native
 * Voice Mode button with its red Stop Agent square. This safely reserves a clean gap
 * between the Dictation (Mic) button and the Stop Agent button (via marginLeft, never
 * mutating React's child list) and renders a matching circular Voice Mode icon on document.body.
 * As soon as the agent finishes and Paseo restores its native Voice Mode icon, this hides
 * immediately and restores original spacing.
 */
export function createRunningVoiceSlotButton(opts: {
  shouldShow: () => boolean;
  onPress: (composerAnchorEl: unknown) => void;
}): RunningVoiceSlotController {
  if (Platform.OS !== "web" || typeof document === "undefined" || !document) {
    return {
      setTheme: () => {},
      setSuppressed: () => {},
      sync: () => {},
      destroy: () => {},
    };
  }

  ensureOverlayStyles();

  let colors: PluginTheme["colors"] = {
    surface0: "#111215",
    surface1: "#191a1f",
    surface2: "#262830",
    border: "#343743",
    foreground: "#f4f5f7",
    foregroundMuted: "#9ca3af",
    accent: "#3b82f6",
    accentForeground: "#ffffff",
    statusSuccess: "#22c55e",
    statusWarning: "#f59e0b",
    statusDanger: "#dc2626",
  };

  let suppressed = false;
  let destroyed = false;
  let syncing = false;
  let slotBtn: MinimalDomElement | null = null;
  let activeComposerBox: MinimalDomElement | null = null;
  let spacedStopEl: MinimalDomElement | null = null;
  let prevStopMarginLeft = "";
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let observer: { observe(t: MinimalDomElement, o: Record<string, unknown>): void; disconnect(): void } | null = null;

  const restoreSpacedStop = () => {
    if (spacedStopEl) {
      try {
        spacedStopEl.style.marginLeft = prevStopMarginLeft;
      } catch {
        // ignore detached node
      }
      spacedStopEl = null;
      prevStopMarginLeft = "";
    }
  };

  const hide = () => {
    restoreSpacedStop();
    activeComposerBox = null;
    if (slotBtn) {
      slotBtn.remove();
      slotBtn = null;
    }
  };

  const findRunningTarget = (): {
    stopBtn: MinimalDomElement;
    micBtn: MinimalDomElement | null;
    composerBox: MinimalDomElement;
  } | null => {
    if (!document) return null;
    const buttons = document.querySelectorAll('[role="button"], button');
    const vh = window?.innerHeight ?? 9999;
    let best: {
      stopBtn: MinimalDomElement;
      micBtn: MinimalDomElement | null;
      composerBox: MinimalDomElement;
      bottom: number;
    } | null = null;

    for (const btn of buttons) {
      if (!isNativeStopAgentLabel(btn.getAttribute("aria-label"))) continue;
      const rect = btn.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20 || rect.bottom <= 0 || rect.top >= vh) continue;

      const composerBox = findComposerBoxFromButton(btn);
      if (!composerBox) continue;

      // Never show our slot if Paseo's own native Voice Mode button is visible in this composer.
      const boxButtons = composerBox.querySelectorAll('[role="button"], button');
      let hasNativeVoice = false;
      let micBtn: MinimalDomElement | null = null;
      for (const b of boxButtons) {
        const kind = classifyNativeButtonLabel(b.getAttribute("aria-label"));
        const br = b.getBoundingClientRect();
        if (br.width < 12 || br.height < 12) continue;
        if (kind === "voice_mode") {
          hasNativeVoice = true;
          break;
        }
        if (kind === "dictation") {
          micBtn = b;
        }
      }
      if (hasNativeVoice) continue;

      if (!best || rect.bottom > best.bottom) {
        best = { stopBtn: btn, micBtn, composerBox, bottom: rect.bottom };
      }
    }

    return best
      ? { stopBtn: best.stopBtn, micBtn: best.micBtn, composerBox: best.composerBox }
      : null;
  };

  const applyButtonTheme = () => {
    if (!slotBtn) return;
    Object.assign(slotBtn.style, {
      backgroundColor: colors.surface2,
      color: colors.foreground,
      border: `1px solid ${colors.border}`,
    });
  };

  const syncNow = () => {
    if (destroyed || syncing) return;
    syncing = true;
    try {
      if (suppressed || !opts.shouldShow()) {
        hide();
        return;
      }

      const target = findRunningTarget();
      if (!target) {
        hide();
        return;
      }

      const { stopBtn, micBtn, composerBox } = target;
      activeComposerBox = composerBox;

      const initialStopRect = stopBtn.getBoundingClientRect();
      const size = Math.max(28, Math.min(34, Math.round(initialStopRect.height)));
      const desiredMargin = `${size + 8}px`;

      if (spacedStopEl !== stopBtn) {
        restoreSpacedStop();
        spacedStopEl = stopBtn;
        prevStopMarginLeft = stopBtn.style.marginLeft ?? "";
      }
      if (stopBtn.style.marginLeft !== desiredMargin) {
        stopBtn.style.marginLeft = desiredMargin;
      }

      // Measure AFTER reserving the slot so coordinates land dead-center between Mic and Stop.
      const stopRect = stopBtn.getBoundingClientRect();
      const micRect = micBtn?.getBoundingClientRect();
      let left: number;
      if (
        micRect &&
        micRect.width > 0 &&
        Math.abs(micRect.top - stopRect.top) < 20 &&
        stopRect.left >= micRect.right + size - 2
      ) {
        left = Math.round((micRect.right + stopRect.left - size) / 2);
      } else {
        left = Math.round(stopRect.left - size - 6);
      }
      const top = Math.round(stopRect.top + (stopRect.height - size) / 2);

      if (!slotBtn && document?.body) {
        slotBtn = document.createElement("button");
        slotBtn.setAttribute("type", "button");
        slotBtn.setAttribute("data-paseo-realtime-slot", "true");
        slotBtn.setAttribute("aria-label", "Start GPT Realtime Voice");
        slotBtn.setAttribute("class", "paseo-rt-btn");
        slotBtn.title = "GPT Realtime Voice";
        slotBtn.innerHTML = SVG_AUDIO_LINES;
        Object.assign(slotBtn.style, {
          position: "fixed",
          zIndex: "30",
          borderRadius: "9999px",
          padding: "0",
          boxSizing: "border-box",
        });
        applyButtonTheme();
        slotBtn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const box = activeComposerBox;
          hide();
          opts.onPress(box);
        });
        document.body.appendChild(slotBtn);
      }

      if (slotBtn) {
        slotBtn.style.left = `${left}px`;
        slotBtn.style.top = `${top}px`;
        slotBtn.style.width = `${size}px`;
        slotBtn.style.height = `${size}px`;
      }
    } finally {
      syncing = false;
    }
  };

  const scheduleSync = () => {
    if (destroyed || syncTimer !== null) return;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncNow();
    }, 45);
  };

  const onLayout = () => scheduleSync();
  window?.addEventListener("resize", onLayout);
  window?.addEventListener("scroll", onLayout, { capture: true });

  if (typeof MutationObserver !== "undefined" && document?.body) {
    observer = new MutationObserver((records) => {
      if (syncing || destroyed) return;
      for (const rec of records) {
        const t = rec.target as Partial<MinimalDomElement> | null;
        if (
          t &&
          typeof t.getAttribute === "function" &&
          (t.getAttribute("data-paseo-realtime-slot") === "true" ||
            t.getAttribute("data-paseo-realtime-overlay") === "true")
        ) {
          continue;
        }
        scheduleSync();
        break;
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-label"],
    });
  }

  scheduleSync();

  return {
    setTheme(nextColors: PluginTheme["colors"]) {
      if (
        colors.surface2 === nextColors.surface2 &&
        colors.foreground === nextColors.foreground &&
        colors.border === nextColors.border
      ) {
        return;
      }
      colors = nextColors;
      applyButtonTheme();
    },
    setSuppressed(nextSuppressed: boolean) {
      if (suppressed === nextSuppressed) return;
      suppressed = nextSuppressed;
      syncNow();
    },
    sync: scheduleSync,
    destroy() {
      destroyed = true;
      if (syncTimer !== null) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
      observer?.disconnect();
      observer = null;
      window?.removeEventListener("resize", onLayout);
      window?.removeEventListener("scroll", onLayout, { capture: true });
      hide();
    },
  };
}
