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
  test("builds GA WebRTC realtime payload without PCM format overrides", () => {
    const payload = buildRealtimeSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        model: "gpt-realtime",
        voice: "marin",
        vadMode: "semantic_vad",
        language: "zh",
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
    assert.equal(payload.model, "gpt-realtime");
    assert.match(payload.instructions, /Fix auth/);
    assert.match(payload.instructions, /Always answer in concise Chinese\./);
    assert.deepEqual(payload.audio.input.turn_detection, { type: "semantic_vad" });
    assert.deepEqual(payload.audio.input.transcription, {
      model: "gpt-4o-mini-transcribe",
      language: "zh",
    });
    assert.equal(payload.audio.input.format, undefined);
    assert.deepEqual(payload.audio.output, { voice: "marin" });
    assert.equal(payload.tools.length, 1);
  });

  test("builds GA WebSocket payload with 24kHz PCM format and server_vad", () => {
    const payload = buildRealtimeSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        vadMode: "server_vad",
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

  test("builds GA transcription session payload for WebRTC and WebSocket dictation", () => {
    const webrtcCfg = buildDictationSessionConfig({
      settings: {
        ...DEFAULT_REALTIME_SETTINGS,
        transcriptionModel: "gpt-4o-transcribe",
        language: "en",
      },
      transport: "webrtc",
    }) as Record<string, any>;

    assert.equal(webrtcCfg.type, "transcription");
    assert.deepEqual(webrtcCfg.audio.input.transcription, {
      model: "gpt-4o-transcribe",
      language: "en",
    });
    assert.equal(webrtcCfg.audio.input.format, undefined);

    const wsCfg = buildDictationSessionConfig({
      settings: DEFAULT_REALTIME_SETTINGS,
      transport: "websocket",
    }) as Record<string, any>;
    assert.equal(wsCfg.type, "transcription");
    assert.deepEqual(wsCfg.audio.input.format, { type: "audio/pcm", rate: 24000 });
    assert.equal(wsCfg.audio.input.turn_detection, null);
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
