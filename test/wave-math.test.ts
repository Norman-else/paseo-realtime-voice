import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  NoiseGateProcessor,
  WAVE_BAND_COUNT,
  extractVoiceBandsFromFft,
  extractVoiceBandsFromPcm,
  shapeVoiceAmplitude,
  stepWaveEnvelope,
} from "../client/wave-math";

describe("wave-math audio-reactive helpers", () => {
  test("shapeVoiceAmplitude gates noise floor and rises monotonically with loudness", () => {
    assert.equal(shapeVoiceAmplitude(0), 0);
    assert.equal(shapeVoiceAmplitude(0.002), 0);
    const quiet = shapeVoiceAmplitude(0.03);
    const medium = shapeVoiceAmplitude(0.1);
    const loud = shapeVoiceAmplitude(0.28);
    assert.ok(quiet > 0.1 && quiet < medium, `expected quiet (${quiet}) < medium (${medium})`);
    assert.ok(medium < loud && loud <= 1, `expected medium (${medium}) < loud (${loud}) <= 1`);
  });

  test("extractVoiceBandsFromFft maps speech FFT bins into 5 bounded bands", () => {
    const silent = extractVoiceBandsFromFft(new Uint8Array(128));
    assert.equal(silent.length, WAVE_BAND_COUNT);
    assert.deepEqual(silent, [0, 0, 0, 0, 0]);

    const bassHeavy = new Uint8Array(128);
    bassHeavy[1] = 220;
    bassHeavy[2] = 200;
    const bassBands = extractVoiceBandsFromFft(bassHeavy, 48000);
    assert.ok(bassBands[0] > 0.5, `expected strong low band, got ${bassBands[0]}`);
    assert.ok(bassBands[0] > bassBands[4], "bass energy should exceed treble band");

    const trebleHeavy = new Uint8Array(128);
    for (let i = 16; i <= 28; i += 1) trebleHeavy[i] = 210;
    const trebleBands = extractVoiceBandsFromFft(trebleHeavy, 48000);
    assert.ok(trebleBands[4] > 0.5, `expected strong upper band, got ${trebleBands[4]}`);
    assert.ok(trebleBands[4] > trebleBands[0], "treble energy should exceed bass band");
  });

  test("extractVoiceBandsFromPcm produces larger volume and bands for louder PCM waves", () => {
    const silence = extractVoiceBandsFromPcm(new Float32Array(512));
    assert.equal(silence.volume, 0);
    assert.deepEqual(silence.bands, [0, 0, 0, 0, 0]);

    const quietWave = new Float32Array(512);
    const loudWave = new Float32Array(512);
    for (let i = 0; i < 512; i += 1) {
      quietWave[i] = Math.sin((i / 24000) * Math.PI * 2 * 220) * 0.05;
      loudWave[i] = Math.sin((i / 24000) * Math.PI * 2 * 220) * 0.35;
    }
    const q = extractVoiceBandsFromPcm(quietWave);
    const l = extractVoiceBandsFromPcm(loudWave);
    assert.ok(l.volume > q.volume && q.volume > 0);
    assert.equal(l.bands.length, WAVE_BAND_COUNT);
    assert.ok(l.bands[0] > q.bands[0]);
  });

  test("stepWaveEnvelope attacks faster than it decays and stays in [0, 1]", () => {
    const attacked = stepWaveEnvelope(0, 1, 0.016);
    const decayed = stepWaveEnvelope(1, 0, 0.016);
    assert.ok(attacked > 1 - decayed, `attack delta (${attacked}) should exceed decay delta (${1 - decayed})`);
    assert.ok(attacked > 0 && attacked <= 1);
    assert.ok(decayed >= 0 && decayed < 1);
  });

  test("NoiseGateProcessor blocks distant chatter, opens on close voice, holds across brief pauses, and closes cleanly", () => {
    const gate = new NoiseGateProcessor("office");
    // Background office chatter below open threshold stays gated closed (0)
    assert.equal(gate.step(0.01, 0), 0);
    assert.equal(gate.step(0.015, 50), 0);

    // Close-range speech crosses open threshold -> opens immediately (1)
    assert.equal(gate.step(0.05, 100), 1);

    // Brief syllable pause (< 380ms hold) stays open so speech isn't chopped
    assert.equal(gate.step(0.004, 250), 1);

    // After hold expires with silence -> closes back to 0
    assert.equal(gate.step(0.004, 520), 0);

    // Strict mode requires higher loudness than office mode to open
    const strictGate = new NoiseGateProcessor("strict");
    assert.equal(strictGate.step(0.028, 0), 0);
    assert.equal(strictGate.step(0.05, 50), 1);
  });
});
