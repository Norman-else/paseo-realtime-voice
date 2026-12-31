import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const REALTIME_MODEL_PRESETS = [
  { value: "gpt-realtime-2.1", label: "gpt-realtime-2.1 (Flagship reasoning, smartest)" },
  { value: "gpt-realtime-2.1-mini", label: "gpt-realtime-2.1-mini (Fast & cost-efficient)" },
  { value: "gpt-realtime-1.5", label: "gpt-realtime-1.5 (Previous flagship)" },
  { value: "gpt-realtime", label: "gpt-realtime (GA standard)" },
] as const;

export const TRANSCRIPTION_MODEL_PRESETS = [
  { value: "gpt-transcribe", label: "gpt-transcribe (Flagship accuracy, best for mixed CN/EN & code)" },
  { value: "gpt-live-transcribe", label: "gpt-live-transcribe (Ultra-low-latency live streaming)" },
  { value: "gpt-4o-transcribe", label: "gpt-4o-transcribe (Legacy high-accuracy)" },
  { value: "gpt-4o-mini-transcribe", label: "gpt-4o-mini-transcribe (Legacy mini)" },
  { value: "whisper-1", label: "whisper-1 (Classic Whisper)" },
] as const;

export const VOICE_PRESETS = [
  "marin",
  "cedar",
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
] as const;

export const realtimeSettingsSchema = z.object({
  transport: z.enum(["webrtc", "websocket"]).default("webrtc"),
  baseUrl: z.string().trim().min(1).default("https://api.openai.com/v1"),
  model: z.string().trim().min(1).default("gpt-realtime"),
  transcriptionModel: z.string().trim().min(1).default("gpt-transcribe"),
  noiseReduction: z.enum(["near_field", "far_field", "off"]).default("near_field"),
  noiseProtection: z.enum(["office", "strict", "standard"]).default("office"),
  allowInterrupt: z.boolean().default(true),
  transcriptionPrompt: z.string().default(""),
  voice: z.string().trim().min(1).default("marin"),
  vadMode: z.enum(["semantic_vad", "server_vad"]).default("server_vad"),
  language: z.string().trim().default(""),
  autoAnnounce: z.boolean().default(true),
  defaultFocusMode: z.enum(["follow_active", "global"]).default("follow_active"),
  idleTimeoutMinutes: z.number().int().min(0).max(240).default(15),
  wsHalfDuplexGuard: z.boolean().default(false),
  takeoverNativeVoiceMode: z.boolean().default(false),
  takeoverNativeDictation: z.boolean().default(false),
  customInstructions: z.string().default(""),
});

export type RealtimeSettingsValues = z.infer<typeof realtimeSettingsSchema>;

export const DEFAULT_REALTIME_SETTINGS: RealtimeSettingsValues = realtimeSettingsSchema.parse({});

export const realtimeSettings = defineSettings({
  id: "realtime-voice",
  scope: "host",
  version: 1,
  schema: realtimeSettingsSchema,
});
