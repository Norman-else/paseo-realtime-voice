import {
  type AgentRef,
  type PluginScreenProps,
  useAgent,
  useAgents,
  useSettings,
} from "@getpaseo/plugin/client";
import { ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { realtimeSettings } from "../shared/settings";
import { useVoiceSnapshot } from "./popover";
import { formatToolActivityLabel, type VoiceController } from "./voice-store";

function AgentFocusChip({
  agentRef,
  selected,
  theme,
  onPick,
}: {
  agentRef: AgentRef;
  selected: boolean;
  theme: PluginScreenProps["theme"];
  onPick: (agentId: string, title: string) => void;
}) {
  const agent = useAgent(agentRef, (a) => ({
    id: a.id,
    title: a.title ?? a.id,
    status: a.status,
  }));
  if (!agent) return null;
  const fontSm = theme.fontSize?.sm ?? 12;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPick(agent.id, agent.title)}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 999,
        backgroundColor: selected ? theme.colors.accent : theme.colors.surface2,
        borderWidth: 1,
        borderColor: selected ? theme.colors.accent : theme.colors.border,
      }}
    >
      <Text
        numberOfLines={1}
        style={{
          color: selected ? theme.colors.accentForeground : theme.colors.foreground,
          fontSize: fontSm,
          maxWidth: 180,
        }}
      >
        {agent.title} · {agent.status}
      </Text>
    </Pressable>
  );
}

export function createVoiceConsoleScreen(
  controller: VoiceController,
  openSettings: (id: string) => void,
  onConsoleVisibilityChange?: (visible: boolean) => void,
) {
  return function VoiceConsoleScreen({ theme, host, layout }: PluginScreenProps) {
    const snap = useVoiceSnapshot(controller);
    const settings = useSettings(realtimeSettings);
    const agentRefs = useAgents();
    const [typedInput, setTypedInput] = useState("");

    useEffect(() => {
      onConsoleVisibilityChange?.(true);
      return () => {
        onConsoleVisibilityChange?.(false);
      };
    }, []);

    const settingsRevision = settings.status === "ready" ? settings.revision : null;
    useEffect(() => {
      if (settings.status === "ready") {
        controller.syncSettings(settings.values);
      }
    }, [settings.status, settingsRevision]);

    const fontSm = theme.fontSize?.sm ?? 12;
    const fontBase = theme.fontSize?.base ?? 14;
    const fontLg = theme.fontSize?.lg ?? 18;
    const pad = layout.compact ? 14 : 24;
    const isCallLive = snap.callStatus === "connected" || snap.callStatus === "connecting";

    const visibleAgents = useMemo(() => agentRefs.slice(0, 20), [agentRefs]);

    const handleSendTyped = () => {
      const value = typedInput.trim();
      if (!value) return;
      controller.sendText(value);
      setTypedInput("");
    };

    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <View
          style={{
            paddingHorizontal: pad,
            paddingVertical: 14,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.border,
            gap: 10,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            <View style={{ gap: 2 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: fontLg, fontWeight: "600" }}>
                GPT Realtime Voice · {host.label}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSm }}>
                Status: {snap.callStatus} ({snap.speakingState}) · Transport:{" "}
                {snap.transport === "webrtc" ? "WebRTC Direct" : "WebSocket Relay"}
                {snap.activeTool && formatToolActivityLabel(snap.activeTool)
                  ? ` · ${formatToolActivityLabel(snap.activeTool)}`
                  : ""}
              </Text>
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                disabled={!snap.isWebSupported}
                onPress={() => {
                  const tabTarget = controller.getLatestTabTarget();
                  void controller.toggleCall({
                    focusedAgentId: snap.focusedAgentId ?? tabTarget.agentId,
                    focusedAgentTitle: snap.focusedAgentTitle ?? tabTarget.title,
                    workspaceId: tabTarget.workspaceId,
                  });
                }}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: isCallLive ? theme.colors.statusDanger : theme.colors.accent,
                  opacity: snap.isWebSupported ? 1 : 0.5,
                }}
              >
                <Text
                  style={{
                    color: theme.colors.accentForeground,
                    fontSize: fontSm,
                    fontWeight: "600",
                  }}
                >
                  {isCallLive ? "Hang Up" : "Start Call"}
                </Text>
              </Pressable>

              {snap.callStatus === "connected" ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => controller.toggleMute()}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 8,
                      backgroundColor: theme.colors.surface2,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                    }}
                  >
                    <Text style={{ color: theme.colors.foreground, fontSize: fontSm }}>
                      {snap.muted ? "Unmute" : "Mute"}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => controller.interrupt()}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 8,
                      backgroundColor: theme.colors.surface2,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                    }}
                  >
                    <Text style={{ color: theme.colors.foreground, fontSize: fontSm }}>
                      Interrupt
                    </Text>
                  </Pressable>
                </>
              ) : null}

              <Pressable
                accessibilityRole="button"
                onPress={() => controller.clearTranscript()}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSm }}>Clear</Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                onPress={() => openSettings("settings")}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: fontSm }}>Settings</Text>
              </Pressable>
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSm }}>Focus:</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                controller.setFocus(null, null);
                controller.setFocusMode("global");
              }}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 999,
                backgroundColor:
                  snap.focusMode === "global" && !snap.focusedAgentId
                    ? theme.colors.accent
                    : theme.colors.surface2,
                borderWidth: 1,
                borderColor:
                  snap.focusMode === "global" && !snap.focusedAgentId
                    ? theme.colors.accent
                    : theme.colors.border,
              }}
            >
              <Text
                style={{
                  color:
                    snap.focusMode === "global" && !snap.focusedAgentId
                      ? theme.colors.accentForeground
                      : theme.colors.foreground,
                  fontSize: fontSm,
                }}
              >
                Global (All Agents)
              </Text>
            </Pressable>
            {visibleAgents.map((ref) => (
              <AgentFocusChip
                key={ref.id}
                agentRef={ref}
                selected={snap.focusedAgentId === ref.id}
                theme={theme}
                onPick={(id, title) => {
                  controller.setFocusMode("follow_active");
                  controller.setFocus(id, title);
                }}
              />
            ))}
          </View>
        </View>

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: pad, gap: 10 }}
        >
          {!snap.isWebSupported ? (
            <View
              style={{
                padding: 14,
                borderRadius: 10,
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Text style={{ color: theme.colors.statusWarning, fontSize: fontBase }}>
                Realtime Voice requires Paseo Desktop or Web. Mobile plugins cannot access the
                device microphone yet, though you can still edit host settings from here.
              </Text>
            </View>
          ) : null}

          {snap.error ? (
            <View
              style={{
                padding: 12,
                borderRadius: 8,
                backgroundColor: theme.colors.surface2,
                borderWidth: 1,
                borderColor: theme.colors.statusDanger,
              }}
            >
              <Text style={{ color: theme.colors.statusDanger, fontSize: fontSm }}>
                {snap.error}
              </Text>
            </View>
          ) : null}

          {snap.lastNotice ? (
            <View
              style={{
                padding: 10,
                borderRadius: 8,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSm }}>
                {snap.lastNotice}
              </Text>
            </View>
          ) : null}

          {snap.transcript.length === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontBase }}>
              No conversation yet. Press Start Call to talk directly to GPT Realtime and control
              your agents on {host.label}.
            </Text>
          ) : (
            snap.transcript.map((item) => (
              <View
                key={`${item.role}_${item.itemId}`}
                style={{
                  padding: 12,
                  borderRadius: 10,
                  backgroundColor:
                    item.role === "user" ? theme.colors.surface2 : theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  gap: 4,
                }}
              >
                <Text
                  style={{
                    color:
                      item.role === "user"
                        ? theme.colors.accent
                        : item.role === "tool"
                          ? theme.colors.statusWarning
                          : theme.colors.foregroundMuted,
                    fontSize: fontSm,
                    fontWeight: "600",
                  }}
                >
                  {item.role === "user"
                    ? "You"
                    : item.role === "assistant"
                      ? "GPT Realtime"
                      : item.role === "tool"
                        ? "Paseo Tool"
                        : "System"}
                </Text>
                <Text style={{ color: theme.colors.foreground, fontSize: fontBase }}>
                  {item.text}
                </Text>
              </View>
            ))
          )}
        </ScrollView>

        <View
          style={{
            paddingHorizontal: pad,
            paddingVertical: 12,
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            flexDirection: "row",
            gap: 8,
            alignItems: "center",
          }}
        >
          <TextInput
            value={typedInput}
            onChangeText={setTypedInput}
            editable={snap.callStatus === "connected"}
            placeholder={
              snap.callStatus === "connected"
                ? "Inject a file path, command, or text into the live voice call..."
                : "Start a call to inject text mid-conversation"
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            onSubmitEditing={handleSendTyped}
            style={{
              flex: 1,
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface1,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: 8,
              paddingHorizontal: 12,
              paddingVertical: 8,
              fontSize: fontBase,
            }}
          />
          <Pressable
            accessibilityRole="button"
            disabled={snap.callStatus !== "connected" || typedInput.trim().length === 0}
            onPress={handleSendTyped}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 9,
              borderRadius: 8,
              backgroundColor: theme.colors.accent,
              opacity:
                snap.callStatus === "connected" && typedInput.trim().length > 0 ? 1 : 0.45,
            }}
          >
            <Text
              style={{
                color: theme.colors.accentForeground,
                fontSize: fontSm,
                fontWeight: "600",
              }}
            >
              Send
            </Text>
          </Pressable>
        </View>
      </View>
    );
  };
}
