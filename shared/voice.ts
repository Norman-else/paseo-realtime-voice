import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const focusModeSchema = z.enum(["follow_active", "global"]);
export type FocusMode = z.infer<typeof focusModeSchema>;

export const voiceSpeakingStateSchema = z.enum(["idle", "listening", "thinking", "speaking"]);
export type VoiceSpeakingState = z.infer<typeof voiceSpeakingStateSchema>;

export const voiceAgentEventSchema = z.object({
  type: z.enum(["agent_finished", "agent_error", "agent_permission"]),
  agentId: z.string(),
  agentTitle: z.string(),
  summary: z.string(),
  eventKey: z.string(),
});
export type VoiceAgentEvent = z.infer<typeof voiceAgentEventSchema>;

export const webrtcConnectRpc = defineRpc({
  name: "voice.webrtc.connect",
  permissions: ["workspace.write"],
  input: z.object({
    sdpOffer: z.string().min(1),
    focusedAgentId: z.string().optional(),
    workspaceId: z.string().optional(),
  }),
  output: z.object({
    sdpAnswer: z.string(),
    callId: z.string().nullable(),
    focusedAgentTitle: z.string().nullable(),
  }),
});

export const webrtcDictationConnectRpc = defineRpc({
  name: "voice.webrtc.dictation_connect",
  permissions: ["workspace.write"],
  input: z.object({
    sdpOffer: z.string().min(1),
  }),
  output: z.object({
    sdpAnswer: z.string(),
    callId: z.string().nullable(),
  }),
});

export const executeToolRpc = defineRpc({
  name: "voice.execute_tool",
  permissions: ["workspace.write"],
  input: z.object({
    callId: z.string(),
    name: z.string(),
    argumentsJson: z.string(),
    focusedAgentId: z.string().optional(),
  }),
  output: z.object({
    outputJson: z.string(),
    newFocusedAgentId: z.string().optional(),
    newFocusedAgentTitle: z.string().optional(),
    trackedAgentId: z.string().optional(),
    endVoiceSession: z.boolean().optional(),
  }),
});

export const watchEventsSub = defineSubscription({
  name: "voice.watch_events",
  permissions: ["workspace.write"],
  input: z.object({
    focusedAgentId: z.string().optional(),
    trackedAgentIds: z.array(z.string()),
    focusMode: focusModeSchema,
  }),
  event: voiceAgentEventSchema,
});

export const wsDownstreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ready"),
    focusedAgentTitle: z.string().nullable(),
  }),
  z.object({
    type: z.literal("state"),
    speakingState: voiceSpeakingStateSchema,
  }),
  z.object({
    type: z.literal("audio"),
    pcm16Base64: z.string(),
  }),
  z.object({
    type: z.literal("transcript"),
    role: z.enum(["user", "assistant", "system"]),
    itemId: z.string(),
    delta: z.string().optional(),
    text: z.string().optional(),
    done: z.boolean(),
  }),
  z.object({
    type: z.literal("tool_event"),
    callId: z.string(),
    name: z.string(),
    phase: z.enum(["started", "finished"]),
    summary: z.string(),
  }),
  z.object({
    type: z.literal("focus_changed"),
    agentId: z.string(),
    agentTitle: z.string(),
  }),
  z.object({
    type: z.literal("barge_in"),
  }),
  z.object({
    type: z.literal("end_session"),
  }),
  z.object({
    type: z.literal("notice"),
    message: z.string(),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
  }),
  z.object({
    type: z.literal("closed"),
    reason: z.string().optional(),
  }),
]);
export type WsDownstreamEvent = z.infer<typeof wsDownstreamEventSchema>;

export const wsSessionSub = defineSubscription({
  name: "voice.ws.session",
  permissions: ["workspace.write"],
  input: z.object({
    sessionId: z.string().min(1),
    focusedAgentId: z.string().optional(),
    workspaceId: z.string().optional(),
    focusMode: focusModeSchema,
  }),
  event: wsDownstreamEventSchema,
});

export const dictationDownstreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  z.object({
    type: z.literal("delta"),
    itemId: z.string(),
    delta: z.string(),
  }),
  z.object({
    type: z.literal("completed"),
    itemId: z.string(),
    text: z.string(),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
  }),
  z.object({
    type: z.literal("closed"),
    reason: z.string().optional(),
  }),
]);
export type DictationDownstreamEvent = z.infer<typeof dictationDownstreamEventSchema>;

export const wsDictationSessionSub = defineSubscription({
  name: "voice.ws.dictation_session",
  permissions: ["workspace.write"],
  input: z.object({
    sessionId: z.string().min(1),
  }),
  event: dictationDownstreamEventSchema,
});

export const wsSendAudioRpc = defineRpc({
  name: "voice.ws.send_audio",
  permissions: ["workspace.write"],
  input: z.object({
    sessionId: z.string().min(1),
    audioBase64: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const wsControlCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("interrupt") }),
  z.object({ action: z.literal("commit") }),
  z.object({
    action: z.literal("update_focus"),
    focusedAgentId: z.string().nullable(),
    focusMode: focusModeSchema.optional(),
  }),
  z.object({
    action: z.literal("send_text"),
    text: z.string().min(1),
  }),
  z.object({ action: z.literal("close") }),
]);
export type WsControlCommand = z.infer<typeof wsControlCommandSchema>;

export const wsControlRpc = defineRpc({
  name: "voice.ws.control",
  permissions: ["workspace.write"],
  input: z.object({
    sessionId: z.string().min(1),
    command: wsControlCommandSchema,
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const sendComposerPromptRpc = defineRpc({
  name: "voice.send_composer_prompt",
  permissions: ["workspace.write"],
  input: z.object({
    agentId: z.string().min(1),
    prompt: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});
