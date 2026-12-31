const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const BASE64_LOOKUP = new Uint8Array(128).fill(255);
for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

export function downsampleFloat32ToInt16(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 24000,
): Int16Array {
  if (input.length === 0) return new Int16Array(0);
  const ratio = inputSampleRate / targetSampleRate;
  const outputLength =
    Math.abs(ratio - 1) < 0.001
      ? input.length
      : Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outputLength);

  for (let i = 0; i < outputLength; i += 1) {
    let sample: number;
    if (Math.abs(ratio - 1) < 0.001) {
      sample = input[i];
    } else {
      const srcIdx = i * ratio;
      const idx0 = Math.floor(srcIdx);
      const idx1 = Math.min(input.length - 1, idx0 + 1);
      const frac = srcIdx - idx0;
      sample = input[idx0] * (1 - frac) + input[idx1] * frac;
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}

export function encodePcm16Base64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >> 18) & 63];
    out += BASE64_ALPHABET[(triplet >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triplet >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triplet & 63] : "=";
  }
  return out;
}

export function decodePcm16Base64(base64: string): Float32Array {
  const clean = base64.replace(/[^A-Za-z0-9+/=]/g, "");
  if (clean.length === 0) return new Float32Array(0);

  let padding = 0;
  if (clean.endsWith("==")) padding = 2;
  else if (clean.endsWith("=")) padding = 1;

  const byteLength = Math.floor((clean.length * 3) / 4) - padding;
  const bytes = new Uint8Array(byteLength);
  let writeIdx = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_LOOKUP[clean.charCodeAt(i)] ?? 0;
    const c1 = BASE64_LOOKUP[clean.charCodeAt(i + 1)] ?? 0;
    const c2 = clean.charCodeAt(i + 2) === 61 ? 0 : (BASE64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0);
    const c3 = clean.charCodeAt(i + 3) === 61 ? 0 : (BASE64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0);
    const triplet = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (writeIdx < byteLength) bytes[writeIdx++] = (triplet >> 16) & 0xff;
    if (writeIdx < byteLength) bytes[writeIdx++] = (triplet >> 8) & 0xff;
    if (writeIdx < byteLength) bytes[writeIdx++] = triplet & 0xff;
  }

  const sampleCount = Math.floor(bytes.byteLength / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  const floats = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    floats[i] = view.getInt16(i * 2, true) / 32768;
  }
  return floats;
}
