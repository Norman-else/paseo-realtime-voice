import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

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
  transcriptionModel: z.string().trim().min(1).default("gpt-4o-mini-transcribe"),
  voice: z.string().trim().min(1).default("marin"),
  vadMode: z.enum(["semantic_vad", "server_vad"]).default("semantic_vad"),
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
