import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  credentialsClearRpc,
  credentialsSaveRpc,
  credentialsStatusRpc,
} from "./shared/credentials";
import {
  DEFAULT_REALTIME_SETTINGS,
  realtimeSettings,
  type RealtimeSettingsValues,
} from "./shared/settings";
import {
  executeToolRpc,
  sendComposerPromptRpc,
  watchEventsSub,
  webrtcConnectRpc,
  webrtcDictationConnectRpc,
  wsControlRpc,
  wsDictationSessionSub,
  wsSendAudioRpc,
  wsSessionSub,
} from "./shared/voice";
import { startAgentWatcher } from "./server/agent-watcher";
import { CredentialStore, defaultCredentialsPath } from "./server/credentials";
import { executePaseoTool, REALTIME_TOOL_DEFINITIONS } from "./server/paseo-tools";
import { exchangeWebRtcSdp } from "./server/realtime-webrtc";
import { RealtimeWsManager } from "./server/realtime-ws";
import {
  buildDictationSessionConfig,
  buildInitialContextBriefing,
  buildRealtimeSessionConfig,
} from "./server/session-config";

export default function contribute(server: PluginServerContext) {
  const credentials = new CredentialStore(defaultCredentialsPath(server.dataDir));
  const settingsHandle = server.registerSettings(realtimeSettings);
  const wsManager = new RealtimeWsManager();

  async function readEffectiveSettings(): Promise<RealtimeSettingsValues> {
    const state = await settingsHandle.read();
    return state.status === "ready" ? state.values : DEFAULT_REALTIME_SETTINGS;
  }

  async function requireApiKey(): Promise<string> {
    const key = await credentials.resolveApiKey();
    if (!key) {
      throw new Error(
        "OpenAI API key is not configured. Open Settings -> Plugins -> Realtime Voice to save your key or set OPENAI_API_KEY on this host.",
      );
    }
    return key;
  }

  server.handle(credentialsStatusRpc, async () => credentials.status());
  server.handle(credentialsSaveRpc, async ({ apiKey }) => credentials.save(apiKey));
  server.handle(credentialsClearRpc, async () => credentials.clear());

  server.handle(webrtcConnectRpc, async (input, context) => {
    const [apiKey, settings] = await Promise.all([requireApiKey(), readEffectiveSettings()]);
    const { briefing, focusedAgentTitle } = await buildInitialContextBriefing(context.paseo, {
      focusedAgentId: input.focusedAgentId,
      workspaceId: input.workspaceId,
      hostName: server.host.label,
    });
    const sessionConfig = buildRealtimeSessionConfig({
      settings,
      transport: "webrtc",
      contextBriefing: briefing,
      tools: REALTIME_TOOL_DEFINITIONS,
    });
    const { sdpAnswer, callId } = await exchangeWebRtcSdp({
      baseUrl: settings.baseUrl,
      apiKey,
      sdpOffer: input.sdpOffer,
      sessionConfig,
    });
    return { sdpAnswer, callId, focusedAgentTitle };
  });

  server.handle(webrtcDictationConnectRpc, async (input) => {
    const [apiKey, settings] = await Promise.all([requireApiKey(), readEffectiveSettings()]);
    const sessionConfig = buildDictationSessionConfig({
      settings,
      transport: "webrtc",
    });
    return exchangeWebRtcSdp({
      baseUrl: settings.baseUrl,
      apiKey,
      sdpOffer: input.sdpOffer,
      sessionConfig,
    });
  });

  server.handle(executeToolRpc, async (input, context) => {
    return executePaseoTool(context.paseo, {
      name: input.name,
      argumentsJson: input.argumentsJson,
      focusedAgentId: input.focusedAgentId,
    });
  });

  server.handle(watchEventsSub, async (input, context) => {
    const tracked = new Set<string>(input.trackedAgentIds);
    if (input.focusedAgentId) tracked.add(input.focusedAgentId);
    const stop = await startAgentWatcher({
      paseo: context.paseo,
      getTrackedIds: () => tracked,
      getFocusMode: () => input.focusMode,
      onEvent: (event) => {
        if (!context.signal.aborted) {
          void context.push(event).catch(() => {});
        }
      },
    });
    return stop;
  });

  server.handle(wsSessionSub, async (input, context) => {
    const [apiKey, settings] = await Promise.all([requireApiKey(), readEffectiveSettings()]);
    return wsManager.startVoiceSession({
      sessionId: input.sessionId,
      apiKey,
      settings,
      paseo: context.paseo,
      hostName: server.host.label,
      focusedAgentId: input.focusedAgentId,
      workspaceId: input.workspaceId,
      focusMode: input.focusMode,
      signal: context.signal,
      push: context.push,
    });
  });

  server.handle(wsDictationSessionSub, async (input, context) => {
    const [apiKey, settings] = await Promise.all([requireApiKey(), readEffectiveSettings()]);
    return wsManager.startDictationSession({
      sessionId: input.sessionId,
      apiKey,
      settings,
      signal: context.signal,
      push: context.push,
    });
  });

  server.handle(wsSendAudioRpc, async ({ sessionId, audioBase64 }) => {
    return { ok: wsManager.sendAudio(sessionId, audioBase64) };
  });

  server.handle(wsControlRpc, async ({ sessionId, command }) => {
    return { ok: await wsManager.control(sessionId, command) };
  });

  server.handle(sendComposerPromptRpc, async ({ agentId, prompt }, context) => {
    const trimmed = prompt.trim();
    if (!trimmed) return { ok: false };
    await context.paseo.agents.ref(agentId).send(trimmed);
    return { ok: true };
  });

  return async () => {
    await wsManager.closeAll();
  };
}
