import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  type SettingsInputHandle,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  credentialsClearRpc,
  credentialsSaveRpc,
  credentialsStatusRpc,
} from "../shared/credentials";
import {
  DEFAULT_REALTIME_SETTINGS,
  realtimeSettings,
  VOICE_PRESETS,
  type RealtimeSettingsValues,
} from "../shared/settings";
import type { VoiceController } from "./voice-store";

export function createSettingsScreen(controller: VoiceController) {
  return function RealtimeVoiceSettingsScreen({ theme, host }: PluginSurfaceProps) {
    const toast = useToast();
    const queryClient = useQueryClient();
    const settings = useSettings(realtimeSettings);

    const getCredStatus = useRpc(credentialsStatusRpc);
    const saveCredKey = useRpc(credentialsSaveRpc);
    const clearCredKey = useRpc(credentialsClearRpc);

    const credQuery = useQuery({
      queryKey: ["paseo-realtime-voice", "credentials", host.id],
      queryFn: () => getCredStatus({}),
    });

    const apiKeyInputRef = useRef<SettingsInputHandle>(null);
    const [apiKeyDraft, setApiKeyDraft] = useState("");
    const [draft, setDraft] = useState<RealtimeSettingsValues>(DEFAULT_REALTIME_SETTINGS);
    const [idleMinutesText, setIdleMinutesText] = useState(
      String(DEFAULT_REALTIME_SETTINGS.idleTimeoutMinutes),
    );
    const [dirty, setDirty] = useState(false);

    const settingsRevision = settings.status === "ready" ? settings.revision : null;
    useEffect(() => {
      if (settings.status === "ready") {
        controller.syncSettings(settings.values);
        if (!dirty) {
          setDraft(settings.values);
          setIdleMinutesText(String(settings.values.idleTimeoutMinutes));
        }
      }
    }, [settings.status, settingsRevision, dirty]);

    const saveKeyMutation = useMutation({
      mutationFn: (key: string) => saveCredKey({ apiKey: key }),
      onSuccess: (next) => {
        setApiKeyDraft("");
        apiKeyInputRef.current?.replaceText("");
        queryClient.setQueryData(["paseo-realtime-voice", "credentials", host.id], next);
        toast.show("OpenAI API key saved on host.", { variant: "success" });
      },
      onError: (err) => {
        toast.error(err instanceof Error ? err.message : "Failed to save API key.");
      },
    });

    const clearKeyMutation = useMutation({
      mutationFn: () => clearCredKey({}),
      onSuccess: (next) => {
        queryClient.setQueryData(["paseo-realtime-voice", "credentials", host.id], next);
        toast.show("Saved API key removed.", { variant: "info" });
      },
      onError: (err) => {
        toast.error(err instanceof Error ? err.message : "Failed to remove API key.");
      },
    });

    const saveImmediate = async (patch: Partial<RealtimeSettingsValues>) => {
      if (settings.status !== "ready") return;
      const next: RealtimeSettingsValues = { ...settings.values, ...patch };
      const ok = await settings.save(next, settings.revision);
      if (ok) {
        setDraft((prev) => ({ ...prev, ...patch }));
        controller.syncSettings(next);
      } else if (settings.saveError) {
        toast.error(settings.saveError);
      }
    };

    const handleSaveDraft = async () => {
      if (settings.status !== "ready") return;
      const parsedMinutes = Number.parseInt(idleMinutesText.trim() || "0", 10);
      const idleTimeoutMinutes = Number.isFinite(parsedMinutes)
        ? Math.max(0, Math.min(240, parsedMinutes))
        : 15;
      const next: RealtimeSettingsValues = {
        ...draft,
        baseUrl: draft.baseUrl.trim() || DEFAULT_REALTIME_SETTINGS.baseUrl,
        model: draft.model.trim() || DEFAULT_REALTIME_SETTINGS.model,
        transcriptionModel:
          draft.transcriptionModel.trim() || DEFAULT_REALTIME_SETTINGS.transcriptionModel,
        voice: draft.voice.trim() || DEFAULT_REALTIME_SETTINGS.voice,
        language: draft.language.trim(),
        idleTimeoutMinutes,
      };
      const ok = await settings.save(next, settings.revision);
      if (ok) {
        setDirty(false);
        setDraft(next);
        setIdleMinutesText(String(next.idleTimeoutMinutes));
        controller.syncSettings(next);
        toast.show("Realtime Voice settings saved.", { variant: "success" });
      } else {
        toast.error(settings.saveError ?? "Failed to save settings.");
      }
    };

    const fontSm = theme.fontSize?.sm ?? 12;
    const fontBase = theme.fontSize?.base ?? 14;
    const ready = settings.status === "ready";
    const activeValues = ready ? settings.values : DEFAULT_REALTIME_SETTINGS;

    const credHint = credQuery.data?.configured
      ? credQuery.data.source === "saved"
        ? `Saved on ${host.label} (${credQuery.data.hint})`
        : `Using OPENAI_API_KEY env on ${host.label} (${credQuery.data.hint})`
      : `Not configured on ${host.label}. Save a key below or export OPENAI_API_KEY on the daemon.`;

    return (
      <View style={{ gap: 20 }}>
        <SettingsSection title="OpenAI API Key">
          <SettingsCard>
            <SettingsRow label="Host credential status" hint={credHint} />
            <SettingsInput
              ref={apiKeyInputRef}
              label="Save API Key (write-only)"
              hint="Stored with 0600 permissions inside this daemon's plugin-data folder. Never returned to clients."
              placeholder="sk-..."
              secureTextEntry
              onChangeText={setApiKeyDraft}
            />
            <SettingsRow label="Actions">
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  disabled={apiKeyDraft.trim().length === 0 || saveKeyMutation.isPending}
                  onPress={() => saveKeyMutation.mutate(apiKeyDraft.trim())}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderRadius: 8,
                    backgroundColor: theme.colors.accent,
                    opacity: apiKeyDraft.trim().length === 0 || saveKeyMutation.isPending ? 0.5 : 1,
                  }}
                >
                  <Text style={{ color: theme.colors.accentForeground, fontSize: fontSm, fontWeight: "600" }}>
                    {saveKeyMutation.isPending ? "Saving..." : "Save Key"}
                  </Text>
                </Pressable>
                {credQuery.data?.source === "saved" ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={clearKeyMutation.isPending}
                    onPress={() => clearKeyMutation.mutate()}
                    style={{
                      paddingHorizontal: 12,
                      paddingVertical: 7,
                      borderRadius: 8,
                      backgroundColor: theme.colors.surface2,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                    }}
                  >
                    <Text style={{ color: theme.colors.statusDanger, fontSize: fontSm }}>
                      Clear Saved Key
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Native Composer Buttons (Desktop / Web)">
          <SettingsCard>
            <SettingsSwitch
              label="Take over native Voice Mode button"
              hint="ON: clicking Paseo's bottom-right Voice Mode button starts this GPT Realtime plugin. OFF: uses Paseo's built-in Voice Mode. Stop Agent & Send buttons are never intercepted."
              value={activeValues.takeoverNativeVoiceMode}
              disabled={!ready || settings.saving}
              onValueChange={(value) => void saveImmediate({ takeoverNativeVoiceMode: value })}
            />
            <SettingsSwitch
              label="Take over native Dictation (Mic) button"
              hint="ON: clicking Paseo's bottom-right Mic button streams OpenAI Realtime dictation directly into the composer (or mutes an active plugin voice call). OFF: uses Paseo's built-in Dictation."
              value={activeValues.takeoverNativeDictation}
              disabled={!ready || settings.saving}
              onValueChange={(value) => void saveImmediate({ takeoverNativeDictation: value })}
            />
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Connection & Models">
          <SettingsCard>
            <SettingsSelect
              label="Audio transport"
              hint="WebRTC connects Mac audio directly to OpenAI (lowest latency, native AEC). WebSocket Relay routes audio through this Paseo daemon (useful on US VPS when Mac lacks TUN VPN)."
              value={activeValues.transport}
              disabled={!ready || settings.saving}
              options={[
                { label: "WebRTC (Direct, recommended)", value: "webrtc" },
                { label: "WebSocket Relay (via Daemon)", value: "websocket" },
              ]}
              onValueChange={(value) => void saveImmediate({ transport: value })}
            />

            <SettingsRow label="OpenAI Realtime GA Base URL" hint="Default: https://api.openai.com/v1">
              <TextInput
                value={draft.baseUrl}
                onChangeText={(text) => {
                  setDirty(true);
                  setDraft((prev) => ({ ...prev, baseUrl: text }));
                }}
                placeholder="https://api.openai.com/v1"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  minWidth: 240,
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  fontSize: fontSm,
                }}
              />
            </SettingsRow>

            <SettingsRow label="Realtime model" hint="GA Realtime model ID (default: gpt-realtime)">
              <TextInput
                value={draft.model}
                onChangeText={(text) => {
                  setDirty(true);
                  setDraft((prev) => ({ ...prev, model: text }));
                }}
                placeholder="gpt-realtime"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  minWidth: 200,
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  fontSize: fontSm,
                }}
              />
            </SettingsRow>

            <SettingsRow
              label="Transcription model"
              hint="Used for streaming dictation & voice-call input transcription"
            >
              <TextInput
                value={draft.transcriptionModel}
                onChangeText={(text) => {
                  setDirty(true);
                  setDraft((prev) => ({ ...prev, transcriptionModel: text }));
                }}
                placeholder="gpt-4o-mini-transcribe"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  minWidth: 200,
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  fontSize: fontSm,
                }}
              />
            </SettingsRow>

            <SettingsSelect
              label="Voice"
              value={
                VOICE_PRESETS.includes(activeValues.voice as (typeof VOICE_PRESETS)[number])
                  ? activeValues.voice
                  : "marin"
              }
              disabled={!ready || settings.saving}
              options={VOICE_PRESETS.map((v) => ({ label: v, value: v }))}
              onValueChange={(value) => void saveImmediate({ voice: value })}
            />
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Voice Behavior">
          <SettingsCard>
            <SettingsSelect
              label="Turn detection (VAD)"
              value={activeValues.vadMode}
              disabled={!ready || settings.saving}
              options={[
                { label: "Semantic VAD (natural pauses)", value: "semantic_vad" },
                { label: "Server VAD (threshold + silence)", value: "server_vad" },
              ]}
              onValueChange={(value) => void saveImmediate({ vadMode: value })}
            />

            <SettingsSelect
              label="Default focus mode"
              value={activeValues.defaultFocusMode}
              disabled={!ready || settings.saving}
              options={[
                { label: "Focus active agent + allow global tools", value: "follow_active" },
                { label: "Global orchestration (watch all agents)", value: "global" },
              ]}
              onValueChange={(value) => void saveImmediate({ defaultFocusMode: value })}
            />

            <SettingsSwitch
              label="Proactive agent announcements"
              hint="Speak aloud when tracked/focused agents finish a turn, fail, or need permission approval."
              value={activeValues.autoAnnounce}
              disabled={!ready || settings.saving}
              onValueChange={(value) => void saveImmediate({ autoAnnounce: value })}
            />

            <SettingsSwitch
              label="WebSocket half-duplex speaker guard"
              hint="Optional safeguard in WebSocket relay mode: mutes mic uplink while assistant speaks if open laptop speakers still cause self-interruption."
              value={activeValues.wsHalfDuplexGuard}
              disabled={!ready || settings.saving}
              onValueChange={(value) => void saveImmediate({ wsHalfDuplexGuard: value })}
            />

            <SettingsRow label="Language hint" hint="Optional ISO code (e.g. zh, en). Leave blank for auto.">
              <TextInput
                value={draft.language}
                onChangeText={(text) => {
                  setDirty(true);
                  setDraft((prev) => ({ ...prev, language: text }));
                }}
                placeholder="auto"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  minWidth: 100,
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  fontSize: fontSm,
                }}
              />
            </SettingsRow>

            <SettingsRow
              label="Idle auto-disconnect (minutes)"
              hint="Prevents forgotten sessions from incurring per-minute Realtime charges (0 = disable)."
            >
              <TextInput
                value={idleMinutesText}
                onChangeText={(text) => {
                  setDirty(true);
                  setIdleMinutesText(text.replace(/[^0-9]/g, ""));
                }}
                placeholder="15"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  minWidth: 80,
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  fontSize: fontSm,
                }}
              />
            </SettingsRow>

            <View style={{ padding: 12, gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: fontBase, fontWeight: "500" }}>
                Custom system instructions
              </Text>
              <TextInput
                multiline
                value={draft.customInstructions}
                onChangeText={(text) => {
                  setDirty(true);
                  setDraft((prev) => ({ ...prev, customInstructions: text }));
                }}
                placeholder="Optional style or workflow instructions appended to the Realtime voice prompt..."
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  minHeight: 76,
                  textAlignVertical: "top",
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface1,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  borderRadius: 8,
                  padding: 10,
                  fontSize: fontSm,
                }}
              />
            </View>

            <SettingsAction
              label="Save text & model fields"
              hint={dirty ? "You have unsaved changes above." : "All settings are up to date."}
              actionLabel={settings.saving ? "Saving..." : "Save Changes"}
              disabled={!ready || settings.saving || !dirty}
              onPress={() => void handleSaveDraft()}
            />
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  };
}
