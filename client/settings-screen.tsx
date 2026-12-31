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

const CUSTOM_MODEL_SENTINEL = "__custom__";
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
    const [customRealtimeMode, setCustomRealtimeMode] = useState(false);
    const [customTranscribeMode, setCustomTranscribeMode] = useState(false);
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

    const isPresetRealtimeModel = REALTIME_MODEL_PRESETS.some(
      (p) => p.value === activeValues.model,
    );
    const isPresetTranscriptionModel = TRANSCRIPTION_MODEL_PRESETS.some(
      (p) => p.value === activeValues.transcriptionModel,
    );
    const showCustomRealtimeInput = customRealtimeMode || !isPresetRealtimeModel;
    const showCustomTranscribeInput = customTranscribeMode || !isPresetTranscriptionModel;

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

            <SettingsSelect
              label="Realtime model (Voice Mode)"
              hint="End-to-end speech-to-speech model for live voice calls. Saves immediately."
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
              <SettingsRow
                label="Custom Realtime model ID"
                hint="Enter any OpenAI Realtime GA model snapshot ID, then click Save Changes below."
              >
                <TextInput
                  value={draft.model}
                  onChangeText={(text) => {
                    setDirty(true);
                    setDraft((prev) => ({ ...prev, model: text }));
                  }}
                  placeholder="gpt-realtime-2.1"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={{
                    minWidth: 220,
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
            ) : null}

            <SettingsSelect
              label="Transcription model (Listening / Dictation)"
              hint="Used for Mic dictation and live user captions. gpt-transcribe gives flagship accuracy; gpt-live-transcribe streams word-by-word (auto-maps to gpt-transcribe inside VAD voice calls). Saves immediately."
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
              <SettingsRow
                label="Custom Transcription model ID"
                hint="Enter any OpenAI transcription model ID, then click Save Changes below."
              >
                <TextInput
                  value={draft.transcriptionModel}
                  onChangeText={(text) => {
                    setDirty(true);
                    setDraft((prev) => ({ ...prev, transcriptionModel: text }));
                  }}
                  placeholder="gpt-transcribe"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={{
                    minWidth: 220,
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
            ) : null}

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
              label="Office anti-interference & noise gate"
              hint="Office & Strict modes disable browser auto-gain (so silence stops amplifying distant coworkers), run a local near-field voice gate, and raise VAD threshold."
              value={activeValues.noiseProtection}
              disabled={!ready || settings.saving}
              options={[
                { label: "Office hands-free (recommended — near-field gate + 0.78 VAD)", value: "office" },
                { label: "Strict noisy office (strongest gate + 0.86 VAD)", value: "strict" },
                { label: "Standard quiet room (auto-gain on + 0.55 VAD)", value: "standard" },
              ]}
              onValueChange={(value) => void saveImmediate({ noiseProtection: value })}
            />

            <SettingsSwitch
              label="Allow interrupting AI mid-speech (barge-in)"
              hint="ON (default): you can interrupt the AI anytime while it speaks. Turn OFF in very noisy spaces if nearby voices still cut off AI responses."
              value={activeValues.allowInterrupt}
              disabled={!ready || settings.saving}
              onValueChange={(value) => void saveImmediate({ allowInterrupt: value })}
            />

            <SettingsSelect
              label="Turn detection (VAD)"
              value={activeValues.vadMode}
              disabled={!ready || settings.saving}
              options={[
                { label: "Server VAD (recommended for office — loudness threshold)", value: "server_vad" },
                { label: "Semantic VAD (natural pauses, more sensitive to distant speech)", value: "semantic_vad" },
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

            <SettingsSelect
              label="Input noise reduction"
              hint="Server-side noise suppression before transcription and VAD."
              value={activeValues.noiseReduction}
              disabled={!ready || settings.saving}
              options={[
                { label: "Near-field (headset / laptop mic, recommended)", value: "near_field" },
                { label: "Far-field (room / desk speakerphone)", value: "far_field" },
                { label: "Off", value: "off" },
              ]}
              onValueChange={(value) => void saveImmediate({ noiseReduction: value })}
            />

            <SettingsRow
              label="Language hint"
              hint="Optional ISO codes (e.g. zh, en for bilingual gpt-transcribe). Leave blank for auto."
            >
              <TextInput
                value={draft.language}
                onChangeText={(text) => {
                  setDirty(true);
                  setDraft((prev) => ({ ...prev, language: text }));
                }}
                placeholder="auto (or zh, en)"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  minWidth: 130,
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
                Transcription vocabulary / prompt hint
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: fontSm }}>
                Optional domain context sent to gpt-transcribe / gpt-live-transcribe to improve technical terms and CN/EN code-switching accuracy.
              </Text>
              <TextInput
                multiline
                value={draft.transcriptionPrompt}
                onChangeText={(text) => {
                  setDirty(true);
                  setDraft((prev) => ({ ...prev, transcriptionPrompt: text }));
                }}
                placeholder="e.g. 中英文混合编程讨论，保留 Paseo、TypeScript、WebRTC、GitHub、API 等英文术语"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={{
                  minHeight: 58,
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
