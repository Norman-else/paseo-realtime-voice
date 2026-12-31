export const WAVE_BAND_COUNT = 5;

const NOISE_FLOOR = 0.005;

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Converts linear RMS (0..1) into an expressive perceptual loudness level (0..1)
 * with a clean noise-floor gate so silent rooms stay calm while quiet speech already ripples.
 */
export function shapeVoiceAmplitude(rms: number): number {
  if (!Number.isFinite(rms) || rms <= NOISE_FLOOR) return 0;
  const normalized = Math.min(1, (rms - NOISE_FLOOR) * 4.8);
  return clamp01(Math.pow(normalized, 0.72));
}

// 5 speech-focused frequency bands in Hz: fundamental/bass -> presence/air
const SPEECH_BAND_EDGES_HZ: readonly [number, number][] = [
  [80, 280],
  [280, 650],
  [650, 1450],
  [1450, 3000],
  [3000, 5800],
];

/**
 * Extracts 5 normalized [0, 1] voice energy bands from Web Audio `getByteFrequencyData`.
 */
export function extractVoiceBandsFromFft(
  freqBins: Uint8Array,
  sampleRate = 48000,
): number[] {
  const out = new Array<number>(WAVE_BAND_COUNT).fill(0);
  if (freqBins.length === 0 || sampleRate <= 0) return out;

  const nyquist = sampleRate / 2;
  const hzPerBin = nyquist / freqBins.length;

  for (let b = 0; b < WAVE_BAND_COUNT; b += 1) {
    const [loHz, hiHz] = SPEECH_BAND_EDGES_HZ[b];
    const startBin = Math.max(1, Math.floor(loHz / hzPerBin));
    const endBin = Math.min(freqBins.length - 1, Math.max(startBin, Math.ceil(hiHz / hzPerBin)));
    let sum = 0;
    let peak = 0;
    let count = 0;
    for (let i = startBin; i <= endBin; i += 1) {
      const v = freqBins[i] / 255;
      sum += v;
      if (v > peak) peak = v;
      count += 1;
    }
    if (count === 0) continue;
    const avg = sum / count;
    const blended = avg * 0.45 + peak * 0.55;
    if (blended <= 0.04) {
      out[b] = 0;
    } else {
      out[b] = clamp01(Math.pow(Math.min(1, (blended - 0.04) * 1.45), 0.85));
    }
  }
  return out;
}

/**
 * Extracts perceptual loudness and 5 organic frequency-tilted bands from a Float32 PCM chunk
 * (used in WebSocket audio relay mode where raw PCM chunks are streamed directly).
 */
export function extractVoiceBandsFromPcm(
  chunk: Float32Array,
): { volume: number; bands: number[] } {
  const bands = new Array<number>(WAVE_BAND_COUNT).fill(0);
  if (chunk.length === 0) return { volume: 0, bands };

  let sumSq = 0;
  let zeroCrossings = 0;
  let prev = chunk[0];
  for (let i = 0; i < chunk.length; i += 1) {
    const s = chunk[i];
    sumSq += s * s;
    if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) {
      zeroCrossings += 1;
    }
    prev = s;
  }

  const rms = Math.sqrt(sumSq / chunk.length);
  const volume = shapeVoiceAmplitude(rms);
  if (volume === 0) return { volume: 0, bands };

  // Estimate spectral centroid tilt from zero-crossing density (0 = low/bass, 1 = bright/treble)
  const zcr = Math.min(1, (zeroCrossings / chunk.length) * 6);
  const subLen = Math.max(1, Math.floor(chunk.length / WAVE_BAND_COUNT));

  for (let b = 0; b < WAVE_BAND_COUNT; b += 1) {
    let subSq = 0;
    const start = b * subLen;
    const end = b === WAVE_BAND_COUNT - 1 ? chunk.length : Math.min(chunk.length, start + subLen);
    for (let i = start; i < end; i += 1) {
      subSq += chunk[i] * chunk[i];
    }
    const localAmp = shapeVoiceAmplitude(Math.sqrt(subSq / Math.max(1, end - start)));
    const bandPos = b / (WAVE_BAND_COUNT - 1);
    const tiltWeight = Math.max(0.45, 1.15 - Math.abs(bandPos - zcr) * 0.85);
    bands[b] = clamp01((volume * 0.55 + localAmp * 0.45) * tiltWeight);
  }

  return { volume, bands };
}

/**
 * Smooth asymmetric audio envelope: snappy attack when voice rises, fluid decay when it drops.
 */
export function stepWaveEnvelope(prev: number, target: number, dtSec: number): number {
  const safePrev = clamp01(prev);
  const safeTarget = clamp01(target);
  const dt = Math.max(0.001, Math.min(0.1, Number.isFinite(dtSec) ? dtSec : 0.016));
  const tau = safeTarget > safePrev ? 0.045 : 0.14;
  const alpha = 1 - Math.exp(-dt / tau);
  const next = safePrev + (safeTarget - safePrev) * alpha;
  return next < 0.004 && safeTarget === 0 ? 0 : clamp01(next);
}

export type NoiseGateMode = "office" | "strict" | "standard";

/**
 * Hysteresis RMS noise gate for suppressing distant office voices before WebRTC/WS upload.
 * Keeps the gate open during short inter-syllable gaps (`holdMs`) so close-range speech stays intact.
 */
export class NoiseGateProcessor {
  private readonly openThreshold: number;
  private readonly closeThreshold: number;
  private readonly holdMs: number;
  private open = false;
  private lastAboveAt = -Infinity;

  constructor(private readonly mode: NoiseGateMode) {
    if (mode === "strict") {
      this.openThreshold = 0.038;
      this.closeThreshold = 0.022;
      this.holdMs = 320;
    } else if (mode === "office") {
      this.openThreshold = 0.022;
      this.closeThreshold = 0.012;
      this.holdMs = 380;
    } else {
      this.openThreshold = 0;
      this.closeThreshold = 0;
      this.holdMs = 0;
    }
  }

  /**
   * Returns target gate gain (`1` = pass speech, `0` = mute background noise).
   */
  step(rms: number, nowMs: number): number {
    if (this.mode === "standard") return 1;
    const safeRms = Number.isFinite(rms) && rms > 0 ? rms : 0;

    if (!this.open) {
      if (safeRms >= this.openThreshold) {
        this.open = true;
        this.lastAboveAt = nowMs;
        return 1;
      }
      return 0;
    }

    if (safeRms >= this.closeThreshold) {
      this.lastAboveAt = nowMs;
      return 1;
    }

    if (nowMs - this.lastAboveAt <= this.holdMs) {
      return 1;
    }

    this.open = false;
    return 0;
  }

  reset() {
    this.open = false;
    this.lastAboveAt = -Infinity;
  }
}
