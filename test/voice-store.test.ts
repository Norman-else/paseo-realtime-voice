import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_REALTIME_SETTINGS } from "../shared/settings";
import { AudioCoordinator } from "../client/audio-coordinator";
import { VoiceController, type VoiceRuntimeDriver, type ActiveVoiceDriverHandle } from "../client/voice-store";

function createFakeDriver() {
  const sentAnnouncements: string[] = [];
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
});
