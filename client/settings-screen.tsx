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
  REALTIME_MODEL_PRESETS,
  realtimeSettings,
  TRANSCRIPTION_MODEL_PRESETS,
  VOICE_PRESETS,
  type RealtimeSettingsValues,
} from "../shared/settings";
import type { VoiceController } from "./voice-store";

const CUSTOM_MODEL_SENTINEL = "__custom__";

const VOICE_LABELS: Record<(typeof VOICE_PRESETS)[number], string> = {
  marin: "marin · Natural",
  coral: "coral · Warm",
  sage: "sage · Soft",
  cedar: "cedar · Deep",
  alloy: "alloy",
  ash: "ash",
  ballad: "ballad",
  echo: "echo",
  shimmer: "shimmer",
  verse: "verse",
};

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
    const [editingKey, setEditingKey] = useState(false);
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [draft, setDraft] = useState<RealtimeSettingsValues>(DEFAULT_REALTIME_SETTINGS);
    const [idleMinutesText, setIdleMinutesText] = useState(
      String(DEFAULT_REALTIME_SETTINGS.idleTimeoutMinutes),
    );
    const [customRealtimeMode, setCustomRealtimeMode] = useState(false);
    const [customTranscribeMode, setCustomTranscribeMode] = useState(false);
    const [dirty, setDirty] = useState(false);

    useEffect(() => {
      setDirty(false);
      setEditingKey(false);
      setApiKeyDraft("");
      setCustomRealtimeMode(false);
      setCustomTranscribeMode(false);
    }, [host.id]);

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
        setEditingKey(false);
        apiKeyInputRef.current?.replaceText("");
        queryClient.setQueryData(["paseo-realtime-voice", "credentials", host.id], next);
        toast.show("OpenAI API key saved.", { variant: "success" });
      },
      onError: (err) => {
        toast.error(err instanceof Error ? err.message : "Failed to save API key.");
      },
    });

    const clearKeyMutation = useMutation({
      mutationFn: () => clearCredKey({}),
      onSuccess: (next) => {
        setEditingKey(false);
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
        transcriptionPrompt: draft.transcriptionPrompt.trim(),
        idleTimeoutMinutes,
      };
      const ok = await settings.save(next, settings.revision);
      if (ok) {
        setDirty(false);
        setDraft(next);
        setIdleMinutesText(String(next.idleTimeoutMinutes));
        controller.syncSettings(next);
        toast.show("Settings saved.", { variant: "success" });
      } else {
        toast.error(settings.saveError ?? "Failed to save settings.");
      }
    };

    const fontSm = theme.fontSize?.sm ?? 12;
    const ready = settings.status === "ready";
    const activeValues = ready ? settings.values : DEFAULT_REALTIME_SETTINGS;

    const isPresetRealtimeModel = REALTIME_MODEL_PRESETS.some(
      (p) => p.value === activeValues.model,
    );
    const isPresetTranscriptionModel = TRANSCRIPTION_MODEL_PRESETS.some(
      (p) => p.value === activeValues.transcriptionModel,
    );
    const showCustomRealtimeInput = customRealtimeMode || !isPresetRealtimeModel;
    const showCustomTranscribeInput = customTranscribeMode || !isPresetTranscriptionModel;

    const isConfigured = Boolean(credQuery.data?.configured);
    const showKeyEditor = !isConfigured || editingKey;

    const credHint = credQuery.data?.configured
      ? credQuery.data.source === "saved"
        ? `Saved on ${host.label} (${credQuery.data.hint})`
        : `Using OPENAI_API_KEY env (${credQuery.data.hint})`
      : `Stored locally on ${host.label} with 0600 permissions`;

    const advancedSummary = [
      activeValues.transport === "webrtc" ? "WebRTC" : "WS Relay",
      activeValues.vadMode === "server_vad" ? "Server VAD" : "Semantic VAD",
      activeValues.idleTimeoutMinutes > 0 ? `${activeValues.idleTimeoutMinutes}m idle` : "No idle limit",
    ].join(" · ");

    const pillBtn = (variant: "primary" | "ghost" | "danger", disabled = false) => ({
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 7,
      backgroundColor:
        variant === "primary" ? theme.colors.accent : theme.colors.surface2,
      borderWidth: variant === "primary" ? 0 : 1,
      borderColor: theme.colors.border,
      opacity: disabled ? 0.45 : 1,
    });

    const multilineStyle = {
      width: "100%" as const,
      minHeight: 68,
      textAlignVertical: "top" as const,
      color: theme.colors.foreground,
      backgroundColor: theme.colors.surface0,
      borderWidth: 1,
      borderColor: theme.colors.border,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      fontSize: fontSm,
    };

    return (
      <View style={{ gap: 22 }}>
        <SettingsSection
          title="OpenAI API Key"
          trailing={
            <Text
              style={{
                fontSize: fontSm,
                color: isConfigured ? theme.colors.statusSuccess : theme.colors.foregroundMuted,
              }}
            >
              {isConfigured ? "Configured" : "Not configured"}
            </Text>
          }
        >
          <SettingsCard>
            {!showKeyEditor ? (
              <SettingsRow label="API Key" hint={credHint}>
                <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setEditingKey(true)}
                    style={pillBtn("ghost")}
                  >
                    <Text style={{ color: theme.colors.foreground, fontSize: fontSm }}>
                      Replace
                    </Text>
                  </Pressable>
                  {credQuery.data?.source === "saved" ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={clearKeyMutation.isPending}
                      onPress={() => clearKeyMutation.mutate()}
                      style={pillBtn("danger", clearKeyMutation.isPending)}
                    >
                      <Text style={{ color: theme.colors.statusDanger, fontSize: fontSm }}>
                        Clear
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </SettingsRow>
            ) : (
              <>
                <SettingsInput
                  ref={apiKeyInputRef}
                  label="API Key"
                  hint={credHint}
                  placeholder="sk-..."
                  secureTextEntry
                  onChangeText={setApiKeyDraft}
                />
                <SettingsRow label="Confirm">
                  <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                    {isConfigured ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          setEditingKey(false);
                          setApiKeyDraft("");
                          apiKeyInputRef.current?.replaceText("");
                        }}
                        style={pillBtn("ghost")}
                      >
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSm }}>
                          Cancel
                        </Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      accessibilityRole="button"
                      disabled={apiKeyDraft.trim().length === 0 || saveKeyMutation.isPending}
                      onPress={() => saveKeyMutation.mutate(apiKeyDraft.trim())}
                      style={pillBtn(
                        "primary",
                        apiKeyDraft.trim().length === 0 || saveKeyMutation.isPending,
                      )}
                    >
                      <Text
                        style={{
                          color: theme.colors.accentForeground,
                          fontSize: fontSm,
                          fontWeight: "600",
                        }}
                      >
                        {saveKeyMutation.isPending ? "Saving..." : "Save Key"}
                      </Text>
                    </Pressable>
                  </View>
                </SettingsRow>
              </>
            )}
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Voice & Models">
          <SettingsCard>
            <SettingsSelect
              label="Voice model"
              value={showCustomRealtimeInput ? CUSTOM_MODEL_SENTINEL : activeValues.model}
              disabled={!ready || settings.saving}
              options={[
                ...REALTIME_MODEL_PRESETS.map((p) => ({ label: p.label, value: p.value })),
                { label: "Custom model ID...", value: CUSTOM_MODEL_SENTINEL },
              ]}
              onValueChange={(value) => {
                if (value === CUSTOM_MODEL_SENTINEL) {
                  setCustomRealtimeMode(true);
                } else {
                  setCustomRealtimeMode(false);
                  void saveImmediate({ model: value });
                }
              }}
            />

            {showCustomRealtimeInput ? (
              <SettingsInput
                key={`model:${host.id}`}
                label="Custom voice model"
                initialValue={draft.model}
                placeholder="gpt-realtime-2.1"
                onChangeText={(text) => {
                  setDirty(true);
                  setDraft((prev) => ({ ...prev, model: text }));
                }}
              />
            ) : null}

            <SettingsSelect
              label="Transcription"
              value={
                showCustomTranscribeInput
                  ? CUSTOM_MODEL_SENTINEL
                  : activeValues.transcriptionModel
              }
              disabled={!ready || settings.saving}
              options={[
                ...TRANSCRIPTION_MODEL_PRESETS.map((p) => ({ label: p.label, value: p.value })),
                { label: "Custom model ID...", value: CUSTOM_MODEL_SENTINEL },
              ]}
              onValueChange={(value) => {
                if (value === CUSTOM_MODEL_SENTINEL) {
                  setCustomTranscribeMode(true);
                } else {
                  setCustomTranscribeMode(false);
                  void saveImmediate({ transcriptionModel: value });
                }
              }}
            />

            {showCustomTranscribeInput ? (
              <SettingsInput
                key={`transcribe:${host.id}`}
                label="Custom transcription model"
                initialValue={draft.transcriptionModel}
                placeholder="gpt-transcribe"
                onChangeText={(text) => {
                  setDirty(true);
                  setDraft((prev) => ({ ...prev, transcriptionModel: text }));
                }}
              />
            ) : null}

            <SettingsSelect
              label="Voice"
              value={
                VOICE_PRESETS.includes(activeValues.voice as (typeof VOICE_PRESETS)[number])
                  ? activeValues.voice
                  : "marin"
              }
              disabled={!ready || settings.saving}
              options={VOICE_PRESETS.map((v) => ({ label: VOICE_LABELS[v] ?? v, value: v }))}
              onValueChange={(value) => void saveImmediate({ voice: value })}
            />

            <SettingsSelect
              label="Noise protection"
              hint="Filters distant office voices before sending audio"
              value={activeValues.noiseProtection}
              disabled={!ready || settings.saving}
              options={[
                { label: "Office (recommended)", value: "office" },
                { label: "Strict (noisy space)", value: "strict" },
                { label: "Quiet room", value: "standard" },
              ]}
              onValueChange={(value) => void saveImmediate({ noiseProtection: value })}
            />
          </SettingsCard>
        </SettingsSection>

        <SettingsSection title="Composer Buttons">
          <SettingsCard>
            <SettingsSwitch
              label="Voice Mode button"
              hint="Replace Paseo's bottom-right voice button with GPT Realtime"
              value={activeValues.takeoverNativeVoiceMode}
              disabled={!ready || settings.saving}
              onValueChange={(value) => void saveImmediate({ takeoverNativeVoiceMode: value })}
            />
            <SettingsSwitch
              label="Dictation button"
              hint="Replace Paseo's bottom-right mic button with OpenAI transcription"
              value={activeValues.takeoverNativeDictation}
              disabled={!ready || settings.saving}
              onValueChange={(value) => void saveImmediate({ takeoverNativeDictation: value })}
            />
          </SettingsCard>
        </SettingsSection>

        <SettingsSection
          title="Advanced"
          trailing={
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowAdvanced((v) => !v)}
            >
              <Text style={{ color: theme.colors.accent, fontSize: fontSm, fontWeight: "500" }}>
                {showAdvanced ? "Hide" : "Show"}
              </Text>
            </Pressable>
          }
        >
          <SettingsCard>
            {!showAdvanced ? (
              <SettingsAction
                label="Connection, VAD & Prompts"
                hint={advancedSummary}
                actionLabel="Configure"
                onPress={() => setShowAdvanced(true)}
              />
            ) : (
              <>
                <SettingsSelect
                  label="Audio transport"
                  hint="Use WebSocket Relay only if direct WebRTC cannot reach OpenAI"
                  value={activeValues.transport}
                  disabled={!ready || settings.saving}
                  options={[
                    { label: "WebRTC Direct", value: "webrtc" },
                    { label: "WebSocket Relay", value: "websocket" },
                  ]}
                  onValueChange={(value) => void saveImmediate({ transport: value })}
                />

                <SettingsSelect
                  label="Turn detection (VAD)"
                  value={activeValues.vadMode}
                  disabled={!ready || settings.saving}
                  options={[
                    { label: "Server VAD (loudness threshold)", value: "server_vad" },
                    { label: "Semantic VAD (natural pauses)", value: "semantic_vad" },
                  ]}
                  onValueChange={(value) => void saveImmediate({ vadMode: value })}
                />

                <SettingsSwitch
                  label="Allow interrupting AI"
                  hint="Interrupt AI speech immediately when you start talking"
                  value={activeValues.allowInterrupt}
                  disabled={!ready || settings.saving}
                  onValueChange={(value) => void saveImmediate({ allowInterrupt: value })}
                />

                <SettingsSwitch
                  label="Agent announcements"
                  hint="Speak aloud when tracked agents finish, fail, or need approval"
                  value={activeValues.autoAnnounce}
                  disabled={!ready || settings.saving}
                  onValueChange={(value) => void saveImmediate({ autoAnnounce: value })}
                />

                <SettingsSelect
                  label="Server noise reduction"
                  value={activeValues.noiseReduction}
                  disabled={!ready || settings.saving}
                  options={[
                    { label: "Near-field (headset / laptop)", value: "near_field" },
                    { label: "Far-field (room)", value: "far_field" },
                    { label: "Off", value: "off" },
                  ]}
                  onValueChange={(value) => void saveImmediate({ noiseReduction: value })}
                />

                <SettingsSelect
                  label="Focus scope"
                  value={activeValues.defaultFocusMode}
                  disabled={!ready || settings.saving}
                  options={[
                    { label: "Focused agent + global tools", value: "follow_active" },
                    { label: "Watch all agents", value: "global" },
                  ]}
                  onValueChange={(value) => void saveImmediate({ defaultFocusMode: value })}
                />

                {activeValues.transport === "websocket" ? (
                  <SettingsSwitch
                    label="Half-duplex speaker guard"
                    hint="Mute mic uplink while AI speaks in WebSocket mode"
                    value={activeValues.wsHalfDuplexGuard}
                    disabled={!ready || settings.saving}
                    onValueChange={(value) => void saveImmediate({ wsHalfDuplexGuard: value })}
                  />
                ) : null}

                <SettingsInput
                  key={`lang:${host.id}`}
                  label="Language hint"
                  hint="Optional ISO codes, e.g. zh, en"
                  initialValue={draft.language}
                  placeholder="auto"
                  onChangeText={(text) => {
                    setDirty(true);
                    setDraft((prev) => ({ ...prev, language: text }));
                  }}
                />

                <SettingsInput
                  key={`idle:${host.id}`}
                  label="Idle auto-disconnect (min)"
                  hint="0 disables auto-disconnect"
                  initialValue={idleMinutesText}
                  placeholder="15"
                  onChangeText={(text) => {
                    setDirty(true);
                    setIdleMinutesText(text.replace(/[^0-9]/g, ""));
                  }}
                />

                <SettingsInput
                  key={`url:${host.id}`}
                  label="API Base URL"
                  initialValue={draft.baseUrl}
                  placeholder="https://api.openai.com/v1"
                  onChangeText={(text) => {
                    setDirty(true);
                    setDraft((prev) => ({ ...prev, baseUrl: text }));
                  }}
                />

                <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 6 }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: fontSm, fontWeight: "500" }}>
                    Transcription vocabulary hint
                  </Text>
                  <TextInput
                    multiline
                    value={draft.transcriptionPrompt}
                    onChangeText={(text) => {
                      setDirty(true);
                      setDraft((prev) => ({ ...prev, transcriptionPrompt: text }));
                    }}
                    placeholder="Optional terms, e.g. Paseo, TypeScript, WebRTC, GitHub"
                    placeholderTextColor={theme.colors.foregroundMuted}
                    style={multilineStyle}
                  />
                </View>

                <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 6 }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: fontSm, fontWeight: "500" }}>
                    Custom voice instructions
                  </Text>
                  <TextInput
                    multiline
                    value={draft.customInstructions}
                    onChangeText={(text) => {
                      setDirty(true);
                      setDraft((prev) => ({ ...prev, customInstructions: text }));
                    }}
                    placeholder="Optional style or workflow instructions..."
                    placeholderTextColor={theme.colors.foregroundMuted}
                    style={multilineStyle}
                  />
                </View>
              </>
            )}

            {dirty ? (
              <SettingsAction
                label="Unsaved text changes"
                actionLabel={settings.saving ? "Saving..." : "Save Changes"}
                disabled={!ready || settings.saving}
                onPress={() => void handleSaveDraft()}
              />
            ) : null}
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  };
}
