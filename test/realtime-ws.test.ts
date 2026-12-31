import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { WebSocketServer, type WebSocket as WsSocket } from "ws";
import { DEFAULT_REALTIME_SETTINGS } from "../shared/settings";
import type { DictationDownstreamEvent, WsDownstreamEvent } from "../shared/voice";
import type { PaseoLike } from "../server/paseo-types";
import { RealtimeWsManager } from "../server/realtime-ws";

async function startMockRealtimeServer() {
  const received: Array<{ url: string; auth: string | undefined; messages: any[] }> = [];
  const sockets: WsSocket[] = [];
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
  const addr = wss.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

  wss.on("connection", (ws, req) => {
    const record = {
      url: req.url ?? "",
      auth: req.headers.authorization,
      messages: [] as any[],
    };
    received.push(record);
    sockets.push(ws);
    ws.on("message", (data) => {
      record.messages.push(JSON.parse(String(data)));
    });
  });

  return {
    baseUrl,
    received,
    sockets,
    close: async () => {
      for (const s of sockets) s.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

function makeSimplePaseo(onAgentUpdateRef?: { emit?: (u: any) => void }): PaseoLike {
  const listeners = new Set<(u: any) => void>();
  if (onAgentUpdateRef) {
    onAgentUpdateRef.emit = (u: any) => {
      for (const fn of listeners) fn(u);
    };
  }
  return {
    workspaces: {
      list: async () => ({ entries: [{ id: "ws_1", name: "demo", workspaceDirectory: "/demo" }] }),
    },
    providers: {
      listAvailable: async () => ({ providers: [{ provider: "claude", available: true }] }),
    },
    agents: {
      list: async () => ({
        entries: [
          {
            agent: {
              id: "ag_1",
              title: "Worker One",
              status: "running",
              provider: "claude",
              cwd: "/demo",
              pendingPermissions: [],
            },
          },
        ],
        subscription: { release: async () => {} },
      }),
      subscribe: (fn: (u: any) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      subscribeAttention: () => {
        const fn = () => {};
        return Object.assign(fn, { ready: Promise.resolve(), release: async () => {} });
      },
      ref: (id: string) => ({
        id,
        refresh: async () => ({
          agent: {
            id,
            title: id === "ag_2" ? "Worker Two" : "Worker One",
            status: "idle",
            provider: "claude",
            cwd: "/demo",
            pendingPermissions: [],
          },
        }),
        send: async () => {},
        timeline: {
          refetch: async () => ({
            entries: [
              { item: { type: "assistant_message", text: "Build succeeded." }, timestamp: "t1" },
            ],
          }),
        },
      }),
    },
  } as unknown as PaseoLike;
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("RealtimeWsManager", () => {
  test("handles voice handshake, audio relay, barge-in, tool execution, queued announcements, and abort cleanup", async () => {
    const server = await startMockRealtimeServer();
    const updateRef: { emit?: (u: any) => void } = {};
    const manager = new RealtimeWsManager();
    const downstream: WsDownstreamEvent[] = [];
    const controller = new AbortController();

    try {
      const cleanup = await manager.startVoiceSession({
        sessionId: "sess_1",
        apiKey: "sk-test-ws-1234",
        settings: {
          ...DEFAULT_REALTIME_SETTINGS,
          baseUrl: server.baseUrl,
          model: "gpt-realtime",
          autoAnnounce: true,
        },
        paseo: makeSimplePaseo(updateRef),
        hostName: "US VPS Claude",
        focusedAgentId: "ag_1",
        focusMode: "follow_active",
        signal: controller.signal,
        push: async (ev) => {
          downstream.push(ev);
        },
      });

      await waitFor(() => server.received.length === 1 && server.received[0].messages.length >= 1);
      assert.equal(server.received[0].url, "/v1/realtime?model=gpt-realtime");
      assert.equal(server.received[0].auth, "Bearer sk-test-ws-1234");
      assert.equal(server.received[0].messages[0].type, "session.update");
      assert.equal(server.received[0].messages[0].session.type, "realtime");
      assert.ok(downstream.some((e) => e.type === "ready"));

      // Audio forwarding
      manager.sendAudio("sess_1", "AAAA");
      await waitFor(() => server.received[0].messages.some((m) => m.type === "input_audio_buffer.append"));
      const appendMsg = server.received[0].messages.find((m) => m.type === "input_audio_buffer.append");
      assert.equal(appendMsg.audio, "AAAA");

      const upstream = server.sockets[0];

      // Response in flight + audio delta + barge-in
      upstream.send(JSON.stringify({ type: "response.created" }));
      upstream.send(JSON.stringify({ type: "response.output_audio.delta", delta: "PCM_CHUNK" }));
      await waitFor(() => downstream.some((e) => e.type === "audio" && e.pcm16Base64 === "PCM_CHUNK"));

      // Agent finishes while assistant is speaking -> MUST queue, not inject yet
      updateRef.emit?.({
        kind: "upsert",
        agent: {
          id: "ag_1",
          title: "Worker One",
          status: "idle",
          updatedAt: "t_done",
          pendingPermissions: [],
        },
      });
      await new Promise((r) => setTimeout(r, 40));
      const injectedEarly = server.received[0].messages.filter(
        (m) => m.type === "conversation.item.create" && m.item?.role === "user",
      );
      assert.equal(injectedEarly.length, 0, "announcement should wait until response.done");

      // Barge-in
      upstream.send(JSON.stringify({ type: "input_audio_buffer.speech_started" }));
      await waitFor(() => downstream.some((e) => e.type === "barge_in"));

      // Response finishes -> queued announcement flushes now
      upstream.send(JSON.stringify({ type: "response.done" }));
      await waitFor(() =>
        server.received[0].messages.some(
          (m) => m.type === "conversation.item.create" && m.item?.role === "user",
        ),
      );

      // Tool call executed inline and changes focus to ag_2
      upstream.send(
        JSON.stringify({
          type: "response.function_call_arguments.done",
          call_id: "call_42",
          name: "set_focus_agent",
          arguments: JSON.stringify({ agentId: "ag_2" }),
        }),
      );
      await waitFor(() =>
        server.received[0].messages.some(
          (m) => m.type === "conversation.item.create" && m.item?.type === "function_call_output",
        ),
      );
      assert.ok(
        downstream.some((e) => e.type === "focus_changed" && e.agentId === "ag_2"),
      );

      // Abort closes upstream socket cleanly
      controller.abort();
      await cleanup();
      await waitFor(() => upstream.readyState === upstream.CLOSED);
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });

  test("handles dictation WebSocket session (?intent=transcription) with commit and completed transcript", async () => {
    const server = await startMockRealtimeServer();
    const manager = new RealtimeWsManager();
    const events: DictationDownstreamEvent[] = [];
    const controller = new AbortController();

    try {
      const cleanup = await manager.startDictationSession({
        sessionId: "dict_1",
        apiKey: "sk-test-dict-9999",
        settings: {
          ...DEFAULT_REALTIME_SETTINGS,
          baseUrl: server.baseUrl,
        },
        signal: controller.signal,
        push: async (ev) => {
          events.push(ev);
        },
      });

      await waitFor(() => server.received.length === 1 && server.received[0].messages.length >= 1);
      assert.equal(server.received[0].url, "/v1/realtime?intent=transcription");
      assert.equal(server.received[0].messages[0].session.type, "transcription");

      manager.sendAudio("dict_1", "BBBB");
      await manager.control("dict_1", { action: "commit" });
      await waitFor(() => server.received[0].messages.some((m) => m.type === "input_audio_buffer.commit"));

      const upstream = server.sockets[0];
      upstream.send(
        JSON.stringify({
          type: "conversation.item.input_audio_transcription.delta",
          item_id: "item_1",
          delta: "你好",
        }),
      );
      upstream.send(
        JSON.stringify({
          type: "conversation.item.input_audio_transcription.completed",
          item_id: "item_1",
          transcript: "你好世界",
        }),
      );

      await waitFor(() => events.some((e) => e.type === "completed" && e.text === "你好世界"));
      await cleanup();
    } finally {
      await manager.closeAll();
      await server.close();
    }
  });
});
