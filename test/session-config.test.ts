import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_REALTIME_SETTINGS } from "../shared/settings";
import {
  buildDictationSessionConfig,
  buildInitialContextBriefing,
  buildRealtimeSessionConfig,
  normalizeRealtimeEndpoints,
} from "../server/session-config";
import type { PaseoLike } from "../server/paseo-types";

describe("normalizeRealtimeEndpoints", () => {
  test("normalizes trailing slash on https OpenAI baseUrl", () => {
    const endpoints = normalizeRealtimeEndpoints("https://api.openai.com/v1/");
    assert.equal(endpoints.callsHttpUrl, "https://api.openai.com/v1/realtime/calls");
    assert.equal(
      endpoints.realtimeWsUrl({ model: "gpt-realtime" }),
      "wss://api.openai.com/v1/realtime?model=gpt-realtime",
    );
  });

  test("appends /v1 when bare api.openai.com origin is configured without path", () => {
    const endpoints = normalizeRealtimeEndpoints("https://api.openai.com");
    assert.equal(endpoints.callsHttpUrl, "https://api.openai.com/v1/realtime/calls");
    assert.equal(
      endpoints.realtimeWsUrl({ model: "gpt-realtime" }),
      "wss://api.openai.com/v1/realtime?model=gpt-realtime",
    );
  });

  test("supports custom http proxy baseUrl and transcription query", () => {
    const endpoints = normalizeRealtimeEndpoints("http://127.0.0.1:8787/proxy///");
    assert.equal(endpoints.callsHttpUrl, "http://127.0.0.1:8787/proxy/realtime/calls");
    assert.equal(
      endpoints.realtimeWsUrl({ intent: "transcription" }),
      "ws://127.0.0.1:8787/proxy/realtime?intent=transcription",
    );
  });

  test("rejects non-http(s) baseUrl schemes", () => {
    assert.throws(() => normalizeRealtimeEndpoints("ftp://example.com/v1"), /http/i);
  });
});

describe("buildRealtimeSessionConfig", () => {
  test("builds GA WebRTC realtime payload using gpt-transcribe with languages array, prompt, and near_field noise reduction", () => {
    const payload = buildRealtimeSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        model: "gpt-realtime-2.1",
        voice: "marin",
        vadMode: "semantic_vad",
        language: "zh, en",
        transcriptionPrompt: "Keep Paseo, WebRTC, and TypeScript intact.",
        noiseReduction: "near_field",
        customInstructions: "Always answer in concise Chinese.",
      },
      transport: "webrtc",
      contextBriefing: "Host: MacBook Pro\nFocused agent: Fix auth",
      tools: [
        {
          type: "function",
          name: "list_agents",
          description: "List agents",
          parameters: { type: "object", properties: {} },
        },
      ],
    }) as Record<string, any>;

    assert.equal(payload.type, "realtime");
    assert.equal(payload.model, "gpt-realtime-2.1");
    assert.match(payload.instructions, /Fix auth/);
    assert.match(payload.instructions, /Always answer in concise Chinese\./);
    assert.deepEqual(payload.audio.input.turn_detection, {
      type: "semantic_vad",
      eagerness: "low",
      interrupt_response: true,
    });
    assert.deepEqual(payload.audio.input.noise_reduction, { type: "near_field" });
    assert.deepEqual(payload.audio.input.transcription, {
      model: "gpt-transcribe",
      languages: ["zh", "en"],
      prompt: "Keep Paseo, WebRTC, and TypeScript intact.",
    });
    assert.equal(payload.audio.input.format, undefined);
    assert.deepEqual(payload.audio.output, { voice: "marin" });
    assert.equal(payload.tools.length, 1);
  });

  test("applies office and strict noiseProtection thresholds and interrupt_response flag in server_vad", () => {
    const officePayload = buildRealtimeSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        vadMode: "server_vad",
        noiseProtection: "office",
        allowInterrupt: false,
      },
      transport: "webrtc",
      contextBriefing: "Host: Mac",
      tools: [],
    }) as Record<string, any>;

    assert.deepEqual(officePayload.audio.input.turn_detection, {
      type: "server_vad",
      threshold: 0.78,
      prefix_padding_ms: 300,
      silence_duration_ms: 650,
      interrupt_response: false,
    });

    const strictPayload = buildRealtimeSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        vadMode: "server_vad",
        noiseProtection: "strict",
        allowInterrupt: true,
      },
      transport: "webrtc",
      contextBriefing: "Host: Mac",
      tools: [],
    }) as Record<string, any>;

    assert.equal(strictPayload.audio.input.turn_detection.threshold, 0.86);
    assert.equal(strictPayload.audio.input.turn_detection.interrupt_response, true);

    // Dictation turn_detection must not emit interrupt_response
    const dictCfg = buildDictationSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        vadMode: "server_vad",
        transcriptionModel: "gpt-transcribe",
      },
      transport: "webrtc",
    }) as Record<string, any>;
    assert.equal(dictCfg.audio.input.turn_detection.interrupt_response, undefined);
  });

  test("maps gpt-live-transcribe to gpt-transcribe inside realtime voice sessions to stay compatible with VAD", () => {
    const payload = buildRealtimeSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        transcriptionModel: "gpt-live-transcribe",
        language: "zh, en",
        noiseReduction: "off",
      },
      transport: "webrtc",
      contextBriefing: "Host: MacBook Pro",
      tools: [],
    }) as Record<string, any>;

    assert.equal(payload.audio.input.transcription.model, "gpt-transcribe");
    assert.deepEqual(payload.audio.input.transcription.languages, ["zh", "en"]);
    assert.equal(payload.audio.input.transcription.language, undefined);
    assert.equal(payload.audio.input.noise_reduction, null);
  });

  test("builds GA WebSocket payload with 24kHz PCM format and server_vad", () => {
    const payload = buildRealtimeSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        vadMode: "server_vad",
        allowInterrupt: true,
        voice: "alloy",
      },
      transport: "websocket",
      contextBriefing: "Host: US VPS Claude",
      tools: [],
    }) as Record<string, any>;

    assert.equal(payload.type, "realtime");
    assert.deepEqual(payload.audio.input.format, { type: "audio/pcm", rate: 24000 });
    assert.deepEqual(payload.audio.output.format, { type: "audio/pcm", rate: 24000 });
    assert.equal(payload.audio.output.voice, "alloy");
    assert.equal(payload.audio.input.turn_detection.type, "server_vad");
    assert.equal(payload.audio.input.turn_detection.interrupt_response, true);
  });

  test("builds GA transcription session payload for gpt-live-transcribe, gpt-transcribe, and legacy models", () => {
    const liveWebrtcCfg = buildDictationSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        transcriptionModel: "gpt-live-transcribe",
        language: "zh, en",
        transcriptionPrompt: "Paseo coding prompt",
        noiseReduction: "far_field",
      },
      transport: "webrtc",
    }) as Record<string, any>;

    assert.equal(liveWebrtcCfg.type, "transcription");
    assert.deepEqual(liveWebrtcCfg.audio.input.transcription, {
      model: "gpt-live-transcribe",
      languages: ["zh", "en"],
      prompt: "Paseo coding prompt",
    });
    assert.equal(liveWebrtcCfg.audio.input.turn_detection, null, "gpt-live-transcribe must disable VAD even on WebRTC");
    assert.deepEqual(liveWebrtcCfg.audio.input.noise_reduction, { type: "far_field" });
    assert.equal(liveWebrtcCfg.audio.input.format, undefined);

    const legacyWebrtcCfg = buildDictationSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        transcriptionModel: "gpt-4o-transcribe",
        language: "en, zh",
      },
      transport: "webrtc",
    }) as Record<string, any>;

    assert.equal(legacyWebrtcCfg.type, "transcription");
    assert.deepEqual(legacyWebrtcCfg.audio.input.transcription, {
      model: "gpt-4o-transcribe",
      language: "en",
    });
    assert.equal(legacyWebrtcCfg.audio.input.transcription.languages, undefined);

    const wsCfg = buildDictationSessionConfig({
      settings: DEFAULT_REALTIME_SETTINGS,
      transport: "websocket",
    }) as Record<string, any>;
    assert.equal(wsCfg.type, "transcription");
    assert.deepEqual(wsCfg.audio.input.format, { type: "audio/pcm", rate: 24000 });
    assert.equal(wsCfg.audio.input.turn_detection, null);
    assert.equal(wsCfg.audio.input.transcription.model, "gpt-transcribe");
  });
});

describe("buildInitialContextBriefing", () => {
  test("includes focused agent summary and caps long history to <= 3200 chars", async () => {
    const hugeMessage = "A".repeat(4500);
    const fakePaseo = {
      workspaces: {
        list: async () => ({ entries: [{ id: "ws_1", name: "infra", directory: "/repo" }] }),
      },
      agents: {
        list: async () => ({
          entries: [
            {
              agent: {
                id: "ag_1",
                title: "Refactor Auth",
                status: "running",
                provider: "claude",
                workspaceId: "ws_1",
                cwd: "/repo",
                pendingPermissions: [],
              },
            },
          ],
        }),
        ref: () => ({
          refresh: async () => ({
            agent: {
              id: "ag_1",
              title: "Refactor Auth",
              status: "running",
              provider: "claude",
              model: "claude-sonnet",
              workspaceId: "ws_1",
              cwd: "/repo",
              pendingPermissions: [],
            },
          }),
          timeline: {
            refetch: async () => ({
              entries: [
                { item: { type: "user_message", text: "Fix login" }, timestamp: "2026-12-31T00:00:00Z" },
                { item: { type: "assistant_message", text: hugeMessage }, timestamp: "2026-12-31T00:01:00Z" },
              ],
            }),
          },
        }),
      },
    } as unknown as PaseoLike;

    const result = await buildInitialContextBriefing(fakePaseo, {
      focusedAgentId: "ag_1",
      hostName: "US VPS Claude",
    });

    assert.equal(result.focusedAgentTitle, "Refactor Auth");
    assert.match(result.briefing, /US VPS Claude/);
    assert.match(result.briefing, /Refactor Auth/);
    assert.ok(result.briefing.length <= 3200, `briefing too long: ${result.briefing.length}`);
  });
});
