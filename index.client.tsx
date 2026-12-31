import { settingsRpc } from "@getpaseo/plugin";
import {
  type PluginClientContext,
  type PluginComposerPillItemProps,
  type PluginSidebarItemProps,
  useAgent,
} from "@getpaseo/plugin/client";
import {
  ComposerPill,
  SidebarFooterIcon,
  SidebarRow,
} from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import {
  DEFAULT_REALTIME_SETTINGS,
  realtimeSettingsSchema,
} from "./shared/settings";
import { getSharedAudioCoordinator } from "./client/audio-coordinator";
import { createVoiceConsoleScreen } from "./client/console-screen";
import { createVoicePopover, useVoiceSnapshot } from "./client/popover";
import { createSettingsScreen } from "./client/settings-screen";
import { VoiceController, formatToolActivityLabel } from "./client/voice-store";
import {
  createNativeComposerOverlay,
  createRunningVoiceSlotButton,
  createWebVoiceRuntimeDriver,
  installNativeButtonTakeover,
} from "./client/web";

export default function contribute(client: PluginClientContext) {
  const coordinator = getSharedAudioCoordinator();
  const hostId = `host_${Math.random().toString(36).slice(2, 8)}`;

  const controller = new VoiceController({
    hostId,
    driver: createWebVoiceRuntimeDriver(),
    coordinator,
    rpc: client.rpc,
    subscribe: client.subscribe,
    getFocusedComposer: () => client.composers({ focused: true })[0] ?? null,
  });

  const nativeOverlay = createNativeComposerOverlay({
    onCancelDictation: () => void controller.cancelDictation(),
    onAcceptDictation: (send) => void controller.acceptDictation({ send }),
    onToggleMute: () => controller.toggleMute(),
    onStopCall: () => void controller.stopCall(),
    onReconnectCall: () => {
      const target = controller.getLatestTabTarget();
      void controller.startCall({
        focusedAgentId: target.agentId,
        focusedAgentTitle: target.title,
        workspaceId: target.workspaceId,
      });
    },
    onInterrupt: () => controller.interrupt(),
    onOpenConsole: () => client.openScreen({ screenId: "console" }),
    onOpenSettings: () => client.openSettings("settings"),
    onDismissError: () => controller.clearError(),
  });

  const runningVoiceSlot = createRunningVoiceSlotButton({
    shouldShow: () => {
      const cfg = controller.getSettings();
      const snap = controller.getSnapshot();
      const overlayOpen =
        snap.callStatus !== "idle" ||
        snap.dictationStatus !== "idle" ||
        Boolean(snap.disconnectNotice) ||
        Boolean(snap.error);
      return (
        cfg.takeoverNativeVoiceMode &&
        !overlayOpen &&
        client.composers({ focused: true }).length > 0
      );
    },
    onPress: (composerAnchorEl) => {
      nativeOverlay.setAnchor(composerAnchorEl);
      const target = controller.getLatestTabTarget();
      void controller.toggleCall({
        focusedAgentId: target.agentId,
        focusedAgentTitle: target.title,
        workspaceId: target.workspaceId,
      });
    },
  });

  const stopOverlaySnap = controller.subscribe(() => {
    nativeOverlay.render(controller.getSnapshot());
    runningVoiceSlot.sync();
  });
  const stopOverlayVol = controller.subscribeVolume((volume, bands) => {
    nativeOverlay.setVolume(volume, bands);
  });

  // Hydrate persisted host settings immediately so native button takeover works right at startup.
  void client
    .rpc(settingsRpc("realtime-voice").read, {})
    .then((res) => {
      if (res.status === "ready") {
        const parsed = realtimeSettingsSchema.safeParse(res.values);
        controller.syncSettings(parsed.success ? parsed.data : DEFAULT_REALTIME_SETTINGS);
      }
    })
    .catch(() => {});

  const stopTakeover = installNativeButtonTakeover({
    getFlags: () => {
      const cfg = controller.getSettings();
      const snap = controller.getSnapshot();
      return {
        voiceMode: cfg.takeoverNativeVoiceMode,
        dictation: cfg.takeoverNativeDictation,
        isCallActive: snap.callStatus === "connected",
      };
    },
    hasFocusedHostComposer: () => client.composers({ focused: true }).length > 0,
    onVoiceModePress: (composerAnchorEl) => {
      nativeOverlay.setAnchor(composerAnchorEl);
      const target = controller.getLatestTabTarget();
      void controller.toggleCall({
        focusedAgentId: target.agentId,
        focusedAgentTitle: target.title,
        workspaceId: target.workspaceId,
      });
    },
    onDictationPress: (composerAnchorEl) => {
      nativeOverlay.setAnchor(composerAnchorEl);
      const snap = controller.getSnapshot();
      const cfg = controller.getSettings();
      if (snap.callStatus === "connected") {
        controller.toggleMute();
      } else if (cfg.takeoverNativeDictation) {
        const target = controller.getLatestTabTarget();
        void controller.toggleDictation({ agentId: target.agentId });
      }
    },
  });

  const PopoverContent = createVoicePopover(controller, (id) => client.openSettings(id));
  const ConsoleScreen = createVoiceConsoleScreen(
    controller,
    (id) => client.openSettings(id),
    (visible) => {
      nativeOverlay.setSuppressed(visible);
      runningVoiceSlot.setSuppressed(visible);
    },
  );
  const SettingsScreen = createSettingsScreen(controller);

  function RealtimeComposerPill({
    theme,
    workspaceId,
    agentId,
    openPopover,
  }: PluginComposerPillItemProps) {
    const snap = useVoiceSnapshot(controller);
    const agentTitle = useAgent(agentId, (a) => a.title ?? a.id);
    const agentStatus = useAgent(agentId, (a) => a.status);

    useEffect(() => {
      nativeOverlay.setTheme(theme.colors);
      runningVoiceSlot.setTheme(theme.colors);
    }, [theme.colors]);

    useEffect(() => {
      runningVoiceSlot.sync();
    }, [agentStatus]);

    useEffect(() => {
      const unregister = controller.registerVisibleAgentTab(
        agentId,
        workspaceId,
        agentTitle ?? undefined,
      );
      const timer = setTimeout(() => {
        nativeOverlay.reposition();
        runningVoiceSlot.sync();
      }, 0);
      return () => {
        clearTimeout(timer);
        unregister();
      };
    }, [agentId, workspaceId, agentTitle]);

    const isCallLive = snap.callStatus === "connected" || snap.callStatus === "connecting";
    const isDictating =
      snap.dictationStatus === "listening" ||
      snap.dictationStatus === "connecting" ||
      snap.dictationStatus === "committing";

    // When native composer button takeover is enabled, keep Paseo's native composer bar clean
    // without an extra floating pill above the composer (the native buttons + in-place overlay
    // handle everything directly, and the sidebar footer icon remains available anytime).
    if (snap.nativeTakeoverActive) {
      return null;
    }

    const label = isCallLive
      ? snap.callStatus === "connecting"
        ? "Connecting..."
        : snap.muted
          ? "Live · Muted"
          : snap.activeTool && formatToolActivityLabel(snap.activeTool)
            ? `Live · ${formatToolActivityLabel(snap.activeTool)}`
            : snap.speakingState === "speaking"
              ? "Live · Speaking"
              : snap.speakingState === "listening"
                ? "Live · Listening"
                : "Live"
      : isDictating
        ? "Dictating..."
        : "Realtime";

    const icon = isCallLive ? (snap.muted ? "MicOff" : "AudioLines") : isDictating ? "Mic" : "AudioLines";

    return (
      <ComposerPill
        icon={icon}
        label={label}
        title="GPT Realtime Voice"
        onPress={() => openPopover(PopoverContent)}
      />
    );
  }

  function RealtimeSidebarFooter({ theme, currentScreen, openScreen }: PluginSidebarItemProps) {
    const snap = useVoiceSnapshot(controller);
    useEffect(() => {
      nativeOverlay.setTheme(theme.colors);
      runningVoiceSlot.setTheme(theme.colors);
    }, [theme.colors]);
    const isLive = snap.callStatus === "connected" || snap.callStatus === "connecting";
    const isDictating = snap.dictationStatus === "listening" || snap.dictationStatus === "connecting";
    return (
      <SidebarFooterIcon
        icon={isLive && snap.muted ? "MicOff" : "AudioLines"}
        label="GPT Realtime Voice"
        active={currentScreen?.screenId === "console" || isLive}
        badge={
          isLive
            ? {
                text: snap.muted ? "MUTE" : "LIVE",
                tone: snap.muted ? "warning" : "accent",
              }
            : isDictating
              ? { text: "MIC", tone: "warning" }
              : undefined
        }
        onPress={() => openScreen({ screenId: "console" })}
      />
    );
  }

  function RealtimeSidebarRowFallback({ theme, currentScreen, openScreen }: PluginSidebarItemProps) {
    const snap = useVoiceSnapshot(controller);
    useEffect(() => {
      nativeOverlay.setTheme(theme.colors);
      runningVoiceSlot.setTheme(theme.colors);
    }, [theme.colors]);
    const isLive = snap.callStatus === "connected" || snap.callStatus === "connecting";
    return (
      <SidebarRow
        icon="AudioLines"
        label={isLive ? "Realtime Voice (Live)" : "Realtime Voice"}
        active={currentScreen?.screenId === "console"}
        onPress={() => openScreen({ screenId: "console" })}
      />
    );
  }

  const removers: Array<() => void> = [];

  removers.push(
    client.addScreen({
      id: "console",
      title: "Realtime Voice",
      Component: ConsoleScreen,
    }),
  );

  removers.push(
    client.addSettingsScreen({
      id: "settings",
      title: "Realtime Voice",
      icon: "AudioLines",
      Component: SettingsScreen,
    }),
  );

  removers.push(
    client.addComposerPillItem({
      id: "realtime-voice-pill",
      title: "GPT Realtime Voice",
      Component: RealtimeComposerPill,
    }),
  );

  if (typeof client.addSidebarFooterIcon === "function") {
    removers.push(
      client.addSidebarFooterIcon({
        id: "realtime-voice-footer",
        title: "GPT Realtime Voice",
        Component: RealtimeSidebarFooter,
      }),
    );
  } else {
    removers.push(
      client.addSidebarHeaderItem({
        id: "realtime-voice-header",
        title: "GPT Realtime Voice",
        Component: RealtimeSidebarRowFallback,
      }),
    );
  }

  removers.push(
    client.addAction({
      id: "toggle-call",
      title: "Toggle GPT Realtime Voice call",
      icon: "AudioLines",
      context: "global",
      async run() {
        const snap = controller.getSnapshot();
        if (snap.callStatus === "idle" && (await coordinator.invokeControl("toggle-call"))) {
          return;
        }
        if (snap.callStatus !== "idle" || client.composers({ focused: true }).length > 0) {
          const target = controller.getLatestTabTarget();
          await controller.toggleCall({
            focusedAgentId: target.agentId,
            focusedAgentTitle: target.title,
            workspaceId: target.workspaceId,
          });
        }
      },
    }),
  );

  removers.push(
    client.addAction({
      id: "toggle-mute",
      title: "Toggle GPT Realtime Voice mute",
      icon: "MicOff",
      context: "global",
      async run() {
        if (await coordinator.invokeControl("toggle-mute")) return;
        controller.toggleMute();
      },
    }),
  );

  removers.push(
    client.addAction({
      id: "open-console",
      title: "Open GPT Realtime Voice console",
      icon: "AudioLines",
      context: "global",
      run({ openScreen }) {
        openScreen({ screenId: "console" });
      },
    }),
  );

  removers.push(
    client.addAction({
      id: "open-settings",
      title: "Open GPT Realtime Voice settings",
      icon: "Settings",
      context: "global",
      run({ openSettings }) {
        openSettings("settings");
      },
    }),
  );

  removers.push(client.addKeybinding({ action: "toggle-call", combo: "Mod+Shift+V" }));
  removers.push(client.addKeybinding({ action: "toggle-mute", combo: "Mod+Shift+M" }));

  removers.push(client.addCommandCenterItem({ id: "cc-toggle-call", action: "toggle-call", keywords: ["voice", "realtime", "gpt"] }));
  removers.push(client.addCommandCenterItem({ id: "cc-toggle-mute", action: "toggle-mute", keywords: ["voice", "mute", "mic"] }));
  removers.push(client.addCommandCenterItem({ id: "cc-open-console", action: "open-console", keywords: ["voice", "realtime", "console"] }));
  removers.push(client.addCommandCenterItem({ id: "cc-open-settings", action: "open-settings", keywords: ["voice", "realtime", "settings"] }));

  return async () => {
    stopTakeover();
    stopOverlaySnap();
    stopOverlayVol();
    runningVoiceSlot.destroy();
    nativeOverlay.destroy();
    for (const remove of removers.reverse()) {
      try {
        remove();
      } catch {
        // ignore cleanup errors
      }
    }
    await controller.dispose();
  };
}
