import {
  type PluginComposerPillPopoverProps,
  useAgent,
  useSettings,
} from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import {
  DEFAULT_REALTIME_SETTINGS,
  realtimeSettings,
  type RealtimeSettingsValues,
} from "../shared/settings";
import { formatToolActivityLabel, type VoiceController, type VoiceStoreSnapshot } from "./voice-store";

export function useVoiceSnapshot(controller: VoiceController): VoiceStoreSnapshot {
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
}

export function createVoicePopover(
  controller: VoiceController,
  openSettings: (id: string) => void,
) {
  return function VoicePopover({
    theme,
    host,
    workspaceId,
    agentId,
    close,
    openScreen,
  }: PluginComposerPillPopoverProps) {
    const snap = useVoiceSnapshot(controller);
    const settings = useSettings(realtimeSettings);
    const tabAgentTitle = useAgent(agentId, (a) => a.title ?? a.id);

    const settingsRevision = settings.status === "ready" ? settings.revision : null;
    useEffect(() => {
      if (settings.status === "ready") {
        controller.syncSettings(settings.values);
      }
    }, [settings.status, settingsRevision]);

    const currentSettings: RealtimeSettingsValues =
      settings.status === "ready" ? settings.values : DEFAULT_REALTIME_SETTINGS;

    const saveToggle = async (
      key: "takeoverNativeVoiceMode" | "takeoverNativeDictation",
      value: boolean,
    ) => {
      if (settings.status !== "ready") return;
      const next = { ...settings.values, [key]: value };
      const ok = await settings.save(next, settings.revision);
      if (ok) {
        controller.syncSettings(next);
      }
    };

    const isCallLive = snap.callStatus === "connected" || snap.callStatus === "connecting";
    const isDictating =
      snap.dictationStatus === "listening" ||
      snap.dictationStatus === "connecting" ||
      snap.dictationStatus === "committing";

    const statusColor =
      snap.callStatus === "connected"
        ? theme.colors.statusSuccess
        : snap.callStatus === "connecting" || isDictating
          ? theme.colors.statusWarning
          : snap.callStatus === "error" || snap.dictationStatus === "error"
            ? theme.colors.statusDanger
            : theme.colors.foregroundMuted;

    const fontSm = theme.fontSize?.sm ?? 12;
    const fontBase = theme.fontSize?.base ?? 14;
    const recentTranscript = useMemo(() => snap.transcript.slice(-8), [snap.transcript]);

    const styles = useMemo(
      () => ({
        root: {
          flex: 1,
          minHeight: 0,
          backgroundColor: theme.colors.surface0,
        },
        header: {
          paddingHorizontal: 14,
          paddingTop: 12,
          paddingBottom: 10,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          gap: 6,
        },
        rowBetween: {
          flexDirection: "row" as const,
          alignItems: "center" as const,
          justifyContent: "space-between" as const,
          gap: 8,
        },
        rowWrap: {
          flexDirection: "row" as const,
          flexWrap: "wrap" as const,
          alignItems: "center" as const,
          gap: 8,
        },
        title: {
          color: theme.colors.foreground,
          fontSize: fontBase,
          fontWeight: "600" as const,
        },
        muted: {
          color: theme.colors.foregroundMuted,
          fontSize: fontSm,
        },
        badge: {
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 999,
          backgroundColor: theme.colors.surface2,
        },
        badgeText: {
          color: theme.colors.foregroundMuted,
          fontSize: Math.max(10, fontSm - 1),
          fontWeight: "500" as const,
        },
        primaryBtn: {
          paddingHorizontal: 12,
          paddingVertical: 7,
          borderRadius: 8,
          backgroundColor: isCallLive ? theme.colors.statusDanger : theme.colors.accent,
        },
        primaryBtnText: {
          color: theme.colors.accentForeground,
          fontSize: fontSm,
          fontWeight: "600" as const,
        },
        secondaryBtn: {
          paddingHorizontal: 10,
          paddingVertical: 7,
          borderRadius: 8,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        secondaryBtnText: {
          color: theme.colors.foreground,
          fontSize: fontSm,
          fontWeight: "500" as const,
        },
        toggleChip: (active: boolean) => ({
          paddingHorizontal: 9,
          paddingVertical: 5,
          borderRadius: 6,
          backgroundColor: active ? theme.colors.accent : theme.colors.surface1,
          borderWidth: 1,
          borderColor: active ? theme.colors.accent : theme.colors.border,
        }),
        toggleChipText: (active: boolean) => ({
          color: active ? theme.colors.accentForeground : theme.colors.foregroundMuted,
          fontSize: Math.max(10, fontSm - 1),
          fontWeight: "500" as const,
        }),
        body: {
          flex: 1,
          paddingHorizontal: 14,
          paddingVertical: 10,
        },
        transcriptItem: {
          marginBottom: 8,
          padding: 8,
          borderRadius: 8,
          backgroundColor: theme.colors.surface1,
        },
        footer: {
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          flexDirection: "row" as const,
          justifyContent: "space-between" as const,
          alignItems: "center" as const,
        },
      }),
      [theme, fontSm, fontBase, isCallLive],
    );

    const statusLabel = isCallLive
      ? snap.callStatus === "connecting"
        ? "Connecting..."
        : snap.muted
          ? "Muted"
          : snap.activeTool
            ? formatToolActivityLabel(snap.activeTool) || "Live"
            : snap.speakingState === "speaking"
              ? "Speaking"
              : snap.speakingState === "listening"
                ? "Listening"
                : snap.speakingState === "thinking"
                  ? "Thinking"
                  : "Live"
      : isDictating
        ? `Dictating (${snap.dictationStatus})`
        : "Idle";

    return (
      <View style={styles.root}>
        <View style={styles.header}>
          <View style={styles.rowBetween}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: statusColor,
                }}
              />
              <Text style={styles.title}>GPT Realtime · {statusLabel}</Text>
            </View>
            <View style={styles.badge}>
              <Text style={styles.badgeText}>
                {currentSettings.transport === "webrtc" ? "WebRTC" : "WS Relay"}
              </Text>
            </View>
          </View>

          <View style={styles.rowBetween}>
            <Text style={styles.muted} numberOfLines={1}>
              Host: {host.label} · Focus:{" "}
              {snap.focusedAgentTitle ?? tabAgentTitle ?? "Global"}
            </Text>
            {isCallLive && snap.focusedAgentId !== agentId ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => controller.setFocus(agentId, tabAgentTitle ?? agentId)}
                style={styles.badge}
              >
                <Text style={{ color: theme.colors.accent, fontSize: fontSm }}>Focus tab</Text>
              </Pressable>
            ) : null}
          </View>

          {!snap.isWebSupported ? (
            <Text style={{ color: theme.colors.statusWarning, fontSize: fontSm }}>
              Realtime Voice requires Paseo Desktop or Web (mobile mic capture is not available in
              plugins yet).
            </Text>
          ) : (
            <View style={styles.rowWrap}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  if (!isCallLive) close();
                  void controller.toggleCall({
                    focusedAgentId: agentId,
                    focusedAgentTitle: tabAgentTitle ?? agentId,
                    workspaceId,
                  });
                }}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>
                  {isCallLive ? "Hang Up" : "Start Voice Call"}
                </Text>
              </Pressable>

              {snap.callStatus === "connected" ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => controller.toggleMute()}
                    style={styles.secondaryBtn}
                  >
                    <Text style={styles.secondaryBtnText}>
                      {snap.muted ? "Unmute" : "Mute"}
                    </Text>
                  </Pressable>
                  {snap.speakingState === "speaking" ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => controller.interrupt()}
                      style={styles.secondaryBtn}
                    >
                      <Text style={styles.secondaryBtnText}>Interrupt</Text>
                    </Pressable>
                  ) : null}
                </>
              ) : (
                <>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      if (isDictating) {
                        void controller.acceptDictation({ send: false });
                      } else {
                        close();
                        void controller.startDictation({ agentId });
                      }
                    }}
                    style={styles.secondaryBtn}
                  >
                    <Text style={styles.secondaryBtnText}>
                      {isDictating ? "Insert Dictation" : "Dictate"}
                    </Text>
                  </Pressable>
                  {isDictating ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void controller.cancelDictation()}
                      style={styles.secondaryBtn}
                    >
                      <Text style={styles.secondaryBtnText}>Cancel</Text>
                    </Pressable>
                  ) : null}
                </>
              )}
            </View>
          )}

          <View style={styles.rowWrap}>
            <Pressable
              accessibilityRole="button"
              disabled={settings.status !== "ready" || settings.saving}
              onPress={() =>
                void saveToggle(
                  "takeoverNativeVoiceMode",
                  !currentSettings.takeoverNativeVoiceMode,
                )
              }
              style={styles.toggleChip(currentSettings.takeoverNativeVoiceMode)}
            >
              <Text style={styles.toggleChipText(currentSettings.takeoverNativeVoiceMode)}>
                Voice btn: {currentSettings.takeoverNativeVoiceMode ? "Plugin" : "Paseo"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={settings.status !== "ready" || settings.saving}
              onPress={() =>
                void saveToggle(
                  "takeoverNativeDictation",
                  !currentSettings.takeoverNativeDictation,
                )
              }
              style={styles.toggleChip(currentSettings.takeoverNativeDictation)}
            >
              <Text style={styles.toggleChipText(currentSettings.takeoverNativeDictation)}>
                Mic btn: {currentSettings.takeoverNativeDictation ? "Plugin" : "Paseo"}
              </Text>
            </Pressable>
          </View>
        </View>

        <ScrollView style={styles.body}>
          {snap.error ? (
            <View
              style={{
                marginBottom: 8,
                padding: 8,
                borderRadius: 8,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text style={{ color: theme.colors.statusDanger, fontSize: fontSm }}>
                {snap.error}
              </Text>
            </View>
          ) : null}

          {snap.lastNotice ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSm, marginBottom: 8 }}>
              {snap.lastNotice}
            </Text>
          ) : null}

          {snap.dictationPreview ? (
            <View style={styles.transcriptItem}>
              <Text style={{ color: theme.colors.accent, fontSize: fontSm }}>
                Dictating: {snap.dictationPreview}
              </Text>
            </View>
          ) : null}

          {recentTranscript.length === 0 ? (
            <Text style={styles.muted}>
              Start a voice call to converse around this agent or orchestrate any agent on{" "}
              {host.label}.
            </Text>
          ) : (
            recentTranscript.map((item) => (
              <View key={`${item.role}_${item.itemId}`} style={styles.transcriptItem}>
                <Text
                  style={{
                    color:
                      item.role === "user"
                        ? theme.colors.accent
                        : item.role === "tool"
                          ? theme.colors.statusWarning
                          : theme.colors.foregroundMuted,
                    fontSize: Math.max(10, fontSm - 1),
                    marginBottom: 2,
                  }}
                >
                  {item.role === "user"
                    ? "You"
                    : item.role === "assistant"
                      ? "Realtime"
                      : item.role === "tool"
                        ? "Tool"
                        : "Notice"}
                </Text>
                <Text style={{ color: theme.colors.foreground, fontSize: fontSm }}>
                  {item.text}
                </Text>
              </View>
            ))
          )}
        </ScrollView>

        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              close();
              openScreen({ screenId: "console" });
            }}
          >
            <Text style={{ color: theme.colors.accent, fontSize: fontSm, fontWeight: "500" }}>
              Open Console
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              close();
              openSettings("settings");
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSm }}>Settings</Text>
          </Pressable>
        </View>
      </View>
    );
  };
}
