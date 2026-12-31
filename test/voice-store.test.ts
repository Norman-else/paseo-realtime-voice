import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_REALTIME_SETTINGS } from "../shared/settings";
import { AudioCoordinator } from "../client/audio-coordinator";
import {
  VoiceController,
  formatToolActivityLabel,
  type VoiceRuntimeDriver,
  type ActiveVoiceDriverHandle,
} from "../client/voice-store";

function createFakeDriver() {
  const sentAnnouncements: string[] = [];
  const sentContextNotes: string[] = [];
  let closedCount = 0;
  let muted = false;
  let currentCallbacks: any = null;

  const driver: VoiceRuntimeDriver = {
    isSupported: () => true,
    startWebRtcVoice: async (opts) => {
      currentCallbacks = opts;
      opts.onReady("Agent Alpha");
      const handle: ActiveVoiceDriverHandle = {
        setMuted: (next) => {
          muted = next;
        },
        interrupt: () => {},
        sendText: (text) => {
          sentAnnouncements.push(text);
        },
        sendContextNote: (text) => {
          sentContextNotes.push(text);
        },
        close: async () => {
          closedCount += 1;
        },
      };
      return handle;
    },
    startWebRtcDictation: async () => ({
      commitAndClose: async () => {},
      close: async () => {},
    }),
    startWsAudioBridge: async () => ({
      setMuted: () => {},
      enqueuePcm16Base64: () => {},
      flushPlayback: () => {},
      setAssistantSpeaking: () => {},
      close: async () => {},
    }),
  };

  return {
    driver,
    sentAnnouncements,
    sentContextNotes,
    getClosedCount: () => closedCount,
    getMuted: () => muted,
    getCallbacks: () => currentCallbacks,
  };
}

describe("AudioCoordinator cross-host handoff", () => {
  test("auto-hangs up Host A when Host B claims mic and routes global controls to active host", async () => {
    const coord = new AudioCoordinator();
    let hostAStopped = false;
    let hostBMuted = false;

    const releaseA = await coord.claim("host_mac", {
      stop: async () => {
        hostAStopped = true;
      },
      toggleMute: () => {},
      toggleCall: async () => {},
    });

    const releaseB = await coord.claim("host_vps", {
      stop: async () => {},
      toggleMute: () => {
        hostBMuted = !hostBMuted;
      },
      toggleCall: async () => {},
    });

    assert.equal(hostAStopped, true, "Host A must be cleanly stopped on handoff");
    assert.equal(coord.getActiveHostId(), "host_vps");

    const handled = await coord.invokeControl("toggle-mute");
    assert.equal(handled, true);
    assert.equal(hostBMuted, true);

    releaseA(); // stale release must not disturb Host B
    assert.equal(coord.getActiveHostId(), "host_vps");

    releaseB();
    assert.equal(coord.getActiveHostId(), null);
  });
});

describe("VoiceController", () => {
  test("caps transcript at 100 items and merges streaming deltas by itemId", async () => {
    const fake = createFakeDriver();
    const coord = new AudioCoordinator();
    const controller = new VoiceController({
      hostId: "host_mac",
      driver: fake.driver,
      coordinator: coord,
      rpc: async () => ({}) as any,
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
      getFocusedComposer: () => null,
    });

    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS, idleTimeoutMinutes: 0 });
    await controller.startCall({ focusedAgentId: "ag_1" });

    // Merge deltas for one assistant item
    fake.getCallbacks().onTranscript({ role: "assistant", itemId: "m1", delta: "Hello ", done: false });
    fake.getCallbacks().onTranscript({ role: "assistant", itemId: "m1", delta: "world", done: false });
    fake.getCallbacks().onTranscript({ role: "assistant", itemId: "m1", text: "Hello world!", done: true });

    assert.equal(controller.getSnapshot().transcript.length, 1);
    assert.equal(controller.getSnapshot().transcript[0].text, "Hello world!");

    // Push 115 items -> capped at 100 (oldest dropped)
    for (let i = 0; i < 115; i += 1) {
      fake.getCallbacks().onTranscript({
        role: "user",
        itemId: `u_${i}`,
        text: `msg ${i}`,
        done: true,
      });
    }
    const snap = controller.getSnapshot();
    assert.equal(snap.transcript.length, 100);
    assert.equal(snap.transcript[0].itemId, "u_15");
    assert.equal(snap.transcript[99].itemId, "u_114");

    await controller.dispose();
  });

  test("queues WebRTC proactive announcements while speaking and flushes when idle", async () => {
    const fake = createFakeDriver();
    let eventHandler: ((ev: any) => void) | null = null;
    const captureHandler = (fn: (ev: any) => void) => {
      eventHandler = fn;
    };
    const controller = new VoiceController({
      hostId: "host_mac",
      driver: fake.driver,
      coordinator: new AudioCoordinator(),
      rpc: async () => ({}) as any,
      subscribe: (_contract, _input, onEvent) => {
        captureHandler(onEvent as any);
        return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
      },
      getFocusedComposer: () => null,
    });

    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS, idleTimeoutMinutes: 0, autoAnnounce: true });
    await controller.startCall({ focusedAgentId: "ag_1" });

    fake.getCallbacks().onSpeakingState("speaking");
    const emitEvent = eventHandler as ((ev: any) => void) | null;
    emitEvent?.({
      type: "agent_finished",
      agentId: "ag_1",
      agentTitle: "Agent Alpha",
      summary: "All tests pass.",
      eventKey: "k1",
    });

    assert.equal(fake.sentAnnouncements.length, 0, "must wait while speaking");

    fake.getCallbacks().onSpeakingState("idle");
    assert.equal(fake.sentAnnouncements.length, 1);
    assert.match(fake.sentAnnouncements[0], /All tests pass/);

    await controller.dispose();
  });

  test("auto-hangs up after idle timeout and cleans up timers on dispose", async () => {
    const fake = createFakeDriver();
    const controller = new VoiceController({
      hostId: "host_mac",
      driver: fake.driver,
      coordinator: new AudioCoordinator(),
      rpc: async () => ({}) as any,
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
      getFocusedComposer: () => null,
      idleTimeoutScaleMs: 25, // 1 minute = 25ms in test
    });

    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS, idleTimeoutMinutes: 1 });
    await controller.startCall({ focusedAgentId: "ag_1" });
    assert.equal(controller.getSnapshot().callStatus, "connected");

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(controller.getSnapshot().callStatus, "idle");
    assert.match(controller.getSnapshot().lastNotice ?? "", /idle|timeout|超时/i);
    assert.equal(fake.getClosedCount(), 1);

    await controller.dispose();
  });

  test("stopCall during in-flight startWebRtcVoice immediately closes the late handle without leaking mic", async () => {
    let resolveStart!: (h: ActiveVoiceDriverHandle) => void;
    let lateHandleClosed = false;

    const slowDriver: VoiceRuntimeDriver = {
      isSupported: () => true,
      startWebRtcVoice: () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
      startWebRtcDictation: async () => ({ commitAndClose: async () => {}, close: async () => {} }),
      startWsAudioBridge: async () => ({
        setMuted: () => {},
        enqueuePcm16Base64: () => {},
        flushPlayback: () => {},
        setAssistantSpeaking: () => {},
        close: async () => {},
      }),
    };

    const coord = new AudioCoordinator();
    const controller = new VoiceController({
      hostId: "host_mac",
      driver: slowDriver,
      coordinator: coord,
      rpc: async () => ({}) as any,
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
      getFocusedComposer: () => null,
    });

    const startPromise = controller.startCall({ focusedAgentId: "ag_1" });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(controller.getSnapshot().callStatus, "connecting");

    // User cancels while WebRTC handshake is still in flight
    await controller.stopCall("User canceled");
    assert.equal(controller.getSnapshot().callStatus, "idle");

    // Late promise resolves -> controller MUST close handle immediately & remain idle
    resolveStart({
      setMuted: () => {},
      interrupt: () => {},
      sendText: () => {},
      sendContextNote: () => {},
      close: async () => {
        lateHandleClosed = true;
      },
    });
    await startPromise;

    assert.equal(lateHandleClosed, true, "late-resolving handle must be closed immediately");
    assert.equal(controller.getSnapshot().callStatus, "idle");
    assert.equal(coord.getActiveHostId(), null);
  });

  test("setFocus sends silent context note without triggering sendText/response.create", async () => {
    const fake = createFakeDriver();
    const controller = new VoiceController({
      hostId: "host_mac",
      driver: fake.driver,
      coordinator: new AudioCoordinator(),
      rpc: async () => ({}) as any,
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
      getFocusedComposer: () => null,
    });
    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS, idleTimeoutMinutes: 0 });
    await controller.startCall({ focusedAgentId: "ag_1" });

    controller.setFocus("ag_2", "Worker Two");
    assert.equal(fake.sentAnnouncements.length, 0, "setFocus must not call sendText");
    assert.equal(fake.sentContextNotes.length, 1);
    assert.match(fake.sentContextNotes[0], /ag_2/);

    await controller.dispose();
  });

  test("syncSettings with unchanged values while idle does not emit spurious store updates, but toggling native takeover does", () => {
    const fake = createFakeDriver();
    const controller = new VoiceController({
      hostId: "host_mac",
      driver: fake.driver,
      coordinator: new AudioCoordinator(),
      rpc: async () => ({}) as any,
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
      getFocusedComposer: () => null,
    });

    let notifications = 0;
    controller.subscribe(() => {
      notifications += 1;
    });
    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS });
    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS });
    assert.equal(notifications, 0, "unchanged settings must not trigger re-renders");
    assert.equal(controller.getSnapshot().nativeTakeoverActive, false);

    controller.syncSettings({
      ...DEFAULT_REALTIME_SETTINGS,
      takeoverNativeVoiceMode: true,
    });
    assert.equal(notifications, 1, "enabling native takeover must notify subscribers");
    assert.equal(controller.getSnapshot().nativeTakeoverActive, true);

    controller.syncSettings({
      ...DEFAULT_REALTIME_SETTINGS,
      takeoverNativeVoiceMode: false,
      takeoverNativeDictation: false,
    });
    assert.equal(notifications, 2, "disabling native takeover must notify subscribers");
    assert.equal(controller.getSnapshot().nativeTakeoverActive, false);
  });

  test("WS acceptDictation waits for completed transcript arriving >350ms after commit and inserts on accept", async () => {
    const fake = createFakeDriver();
    let dictPush: ((ev: any) => void) | null = null;
    const inserted: string[] = [];

    const controller = new VoiceController({
      hostId: "host_vps",
      driver: fake.driver,
      coordinator: new AudioCoordinator(),
      rpc: (async (_contract: any, input: any) => {
        if (input?.command?.action === "commit") {
          setTimeout(() => {
            dictPush?.({ type: "completed", itemId: "d1", text: "remote vps phrase" });
          }, 480);
        }
        return { ok: true };
      }) as any,
      subscribe: (_contract, _input, onEvent) => {
        dictPush = onEvent as any;
        setTimeout(() => dictPush?.({ type: "ready" }), 5);
        return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
      },
      getFocusedComposer: () => ({
        prompt: "",
        insertText: (text: string) => inserted.push(text),
        setPrompt: () => {},
        focus: async () => {},
      }),
    });

    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS, transport: "websocket" });
    await controller.startDictation();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(controller.getSnapshot().dictationStatus, "listening");

    await controller.acceptDictation({ send: false });
    assert.deepEqual(inserted, ["remote vps phrase"]);
    await controller.dispose();
  });

  test("cancelDictation discards accumulated transcript without touching composer", async () => {
    const fake = createFakeDriver();
    let dictPush: ((ev: any) => void) | null = null;
    const inserted: string[] = [];

    const controller = new VoiceController({
      hostId: "host_mac",
      driver: fake.driver,
      coordinator: new AudioCoordinator(),
      rpc: (async () => ({ ok: true })) as any,
      subscribe: (_contract, _input, onEvent) => {
        dictPush = onEvent as any;
        setTimeout(() => dictPush?.({ type: "ready" }), 5);
        return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
      },
      getFocusedComposer: () => ({
        prompt: "keep me",
        insertText: (text: string) => inserted.push(text),
        setPrompt: () => {},
        focus: async () => {},
      }),
    });

    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS, transport: "websocket" });
    await controller.startDictation();
    await new Promise((r) => setTimeout(r, 15));
    const pushDictEvent = (ev: any) => {
      dictPush?.(ev);
    };
    pushDictEvent({ type: "completed", itemId: "seg1", text: "discard this" });
    assert.equal(inserted.length, 0, "must buffer until accept instead of inserting immediately");
    assert.match(controller.getSnapshot().dictationPreview, /discard this/);

    await controller.cancelDictation();
    assert.equal(inserted.length, 0, "cancel must not insert buffered dictation");
    assert.equal(controller.getSnapshot().dictationStatus, "idle");
    await controller.dispose();
  });

  test("acceptDictation({ send: true }) combines draft + dictation, clears composer, and sends to focused agent", async () => {
    const fake = createFakeDriver();
    let dictPush: ((ev: any) => void) | null = null;
    let promptText = "Prefix:";
    const sentPrompts: Array<{ agentId: string; prompt: string }> = [];

    const controller = new VoiceController({
      hostId: "host_mac",
      driver: fake.driver,
      coordinator: new AudioCoordinator(),
      rpc: (async (contract: any, input: any) => {
        if (input?.command?.action === "commit") {
          setTimeout(() => {
            dictPush?.({ type: "completed", itemId: "d2", text: "ship the fix" });
          }, 20);
        }
        if (contract?.name === "voice.send_composer_prompt") {
          sentPrompts.push(input);
        }
        return { ok: true };
      }) as any,
      subscribe: (_contract, _input, onEvent) => {
        dictPush = onEvent as any;
        setTimeout(() => dictPush?.({ type: "ready" }), 5);
        return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
      },
      getFocusedComposer: () => ({
        get prompt() {
          return promptText;
        },
        insertText: (text: string) => {
          promptText += text;
        },
        setPrompt: (text: string) => {
          promptText = text;
        },
        focus: async () => {},
      }),
    });

    controller.registerVisibleAgentTab("ag_42", "ws_1", "Main Agent");
    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS, transport: "websocket" });
    await controller.startDictation();
    await new Promise((r) => setTimeout(r, 15));

    await controller.acceptDictation({ send: true });
    assert.equal(promptText, "");
    assert.deepEqual(sentPrompts, [{ agentId: "ag_42", prompt: "Prefix: ship the fix" }]);
    await controller.dispose();
  });

  test("sets disconnectNotice on unexpected disconnect or idle timeout, but leaves it null on manual stopCall", async () => {
    const fake = createFakeDriver();
    const controller = new VoiceController({
      hostId: "host_mac",
      driver: fake.driver,
      coordinator: new AudioCoordinator(),
      rpc: async () => ({}) as any,
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
      getFocusedComposer: () => null,
    });

    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS, idleTimeoutMinutes: 0 });
    await controller.startCall({ focusedAgentId: "ag_1" });
    assert.equal(controller.getSnapshot().disconnectNotice, null);

    // Unexpected disconnect from WebRTC driver
    fake.getCallbacks().onClosed("WebRTC connection lost (network or sleep).");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(controller.getSnapshot().callStatus, "idle");
    assert.equal(
      controller.getSnapshot().disconnectNotice,
      "WebRTC connection lost (network or sleep).",
    );

    // Starting a new call clears disconnectNotice
    await controller.startCall({ focusedAgentId: "ag_1" });
    assert.equal(controller.getSnapshot().disconnectNotice, null);

    // Manual stopCall leaves disconnectNotice null
    await controller.stopCall();
    assert.equal(controller.getSnapshot().disconnectNotice, null);
    await controller.dispose();
  });

  test("end_voice_session tool result closes the voice session cleanly without disconnectNotice", async () => {
    const fake = createFakeDriver();
    const controller = new VoiceController({
      hostId: "host_mac",
      driver: fake.driver,
      coordinator: new AudioCoordinator(),
      rpc: (async (contract: any) => {
        if (contract?.name === "voice.execute_tool") {
          return {
            outputJson: JSON.stringify({ ok: true, ending: true }),
            endVoiceSession: true,
          };
        }
        return {};
      }) as any,
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
      getFocusedComposer: () => null,
    });

    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS, idleTimeoutMinutes: 0 });
    await controller.startCall({ focusedAgentId: "ag_1" });
    assert.equal(controller.getSnapshot().callStatus, "connected");

    await fake.getCallbacks().executeTool({
      callId: "c_end",
      name: "end_voice_session",
      argumentsJson: "{}",
    });
    await new Promise((r) => setTimeout(r, 140));
    fake.getCallbacks().onSpeakingState("idle");
    await new Promise((r) => setTimeout(r, 240));

    assert.equal(controller.getSnapshot().callStatus, "idle");
    assert.equal(controller.getSnapshot().disconnectNotice, null);
    assert.equal(fake.getClosedCount(), 1);
    await controller.dispose();
  });

  test("formatToolActivityLabel returns human-readable labels instead of raw snake_case tool names", () => {
    const sendLabel = formatToolActivityLabel("send_agent_prompt");
    assert.ok(sendLabel.length > 0 && !sendLabel.includes("send_agent_prompt"));
    const inspectLabel = formatToolActivityLabel("get_focused_agent_context");
    assert.ok(inspectLabel.length > 0 && !inspectLabel.includes("get_focused_agent_context"));
    assert.equal(formatToolActivityLabel("end_voice_session"), "");
  });

  test("late user transcription never clobbers liveCaption while assistant is streaming its reply", async () => {
    const fake = createFakeDriver();
    const controller = new VoiceController({
      hostId: "host_mac",
      driver: fake.driver,
      coordinator: new AudioCoordinator(),
      rpc: async () => ({}) as any,
      subscribe: () => Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} }),
      getFocusedComposer: () => null,
    });

    controller.syncSettings({ ...DEFAULT_REALTIME_SETTINGS, idleTimeoutMinutes: 0 });
    await controller.startCall({ focusedAgentId: "ag_1" });

    // User finishes speaking -> assistant begins streaming immediately
    fake.getCallbacks().onSpeakingState("listening");
    fake.getCallbacks().onSpeakingState("speaking");
    fake.getCallbacks().onTranscript({
      role: "assistant",
      itemId: "ai_1",
      delta: "你好，我来看一下",
      done: false,
    });
    assert.equal(controller.getSnapshot().liveCaption?.text, "你好，我来看一下");

    // Late gpt-transcribe completed event for user's earlier utterance arrives mid-reply
    fake.getCallbacks().onTranscript({
      role: "user",
      itemId: "u_0",
      text: "Halo.",
      done: true,
    });
    // Must stay on assistant's live reply instead of reverting to "Halo."
    assert.equal(controller.getSnapshot().liveCaption?.role, "assistant");
    assert.equal(controller.getSnapshot().liveCaption?.text, "你好，我来看一下");

    // Assistant continues streaming -> liveCaption updates smoothly
    fake.getCallbacks().onTranscript({
      role: "assistant",
      itemId: "ai_1",
      delta: "目前方案已经更新完成。",
      done: false,
    });
    assert.equal(
      controller.getSnapshot().liveCaption?.text,
      "你好，我来看一下目前方案已经更新完成。",
    );

    await controller.dispose();
  });
});
