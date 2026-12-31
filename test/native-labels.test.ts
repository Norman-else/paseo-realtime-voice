import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { classifyNativeButtonLabel, isNativeStopAgentLabel } from "../shared/native-labels";
import { encodePcm16Base64, decodePcm16Base64, downsampleFloat32ToInt16 } from "../client/pcm";

describe("classifyNativeButtonLabel", () => {
  test("recognizes Voice Mode button labels across Paseo locales", () => {
    for (const label of [
      "Enable Voice mode",
      "启用语音模式",
      "音声モードを有効にする",
      "음성 모드 켜기",
      "Habilitar el modo de voz",
      "Activer le mode vocal",
      "Ativar modo de voz",
      "Включить голосовой режим",
      "تمكين الوضع الصوتي",
    ]) {
      assert.equal(classifyNativeButtonLabel(label), "voice_mode", `failed for ${label}`);
    }
  });

  test("recognizes Dictation button labels across Paseo locales", () => {
    for (const label of [
      "Start dictation",
      "Stop dictation",
      "开始听写",
      "停止听写",
      "音声入力を開始",
      "音声入力を停止",
      "받아쓰기 시작",
      "Iniciar dictado",
      "detener el dictado",
      "Démarrer la dictée",
      "Iniciar ditado",
      "Начать диктовку",
      "بدء الإملاء",
    ]) {
      assert.equal(classifyNativeButtonLabel(label), "dictation", `failed for ${label}`);
    }
  });

  test("strictly rejects Stop agent, Send message, Queue message, and native Mute labels", () => {
    for (const label of [
      "Stop agent",
      "停止智能体",
      "Canceling agent",
      "正在取消智能体",
      "Send message",
      "发送消息",
      "Queue message",
      "排队消息",
      "Mute Voice mode",
      "Unmute Voice mode",
      "静音语音模式",
      "取消静音语音模式",
      "",
      "   ",
      undefined,
      null,
    ]) {
      assert.equal(classifyNativeButtonLabel(label), null, `must reject: ${String(label)}`);
    }
  });

  test("isNativeStopAgentLabel recognizes Stop/Canceling agent labels across all 9 Paseo locales", () => {
    for (const label of [
      "Stop agent",
      "Canceling agent",
      "停止智能体",
      "正在取消智能体",
      "エージェントを停止",
      "에이전트 중지",
      "detener agente",
      "Arrêter l’agent",
      "Parar agente",
      "Остановить агента",
      "توقف الوكيل",
    ]) {
      assert.equal(isNativeStopAgentLabel(label), true, `expected stop label for ${label}`);
    }
    for (const nonStop of [
      "Enable Voice mode",
      "启用语音模式",
      "Start dictation",
      "开始听写",
      "Send message",
      "Queue message",
      "",
      null,
      undefined,
    ]) {
      assert.equal(isNativeStopAgentLabel(nonStop), false, `must not match stop label: ${String(nonStop)}`);
    }
  });
});

describe("PCM16 resampling and base64 codecs", () => {
  test("downsamples 48kHz Float32 to 24kHz Int16 and round-trips through base64", () => {
    const input48k = new Float32Array(96);
    for (let i = 0; i < input48k.length; i += 1) {
      input48k[i] = Math.sin((i / 48) * Math.PI * 2) * 0.5;
    }
    const pcm24k = downsampleFloat32ToInt16(input48k, 48000, 24000);
    assert.equal(pcm24k.length, 48);

    const b64 = encodePcm16Base64(pcm24k);
    const decoded = decodePcm16Base64(b64);
    assert.equal(decoded.length, 48);
    for (let i = 0; i < decoded.length; i += 1) {
      assert.ok(Math.abs(decoded[i] - pcm24k[i] / 32768) < 0.001);
    }
  });
});
