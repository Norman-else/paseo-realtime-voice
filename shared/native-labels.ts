/**
 * Exact `aria-label` strings rendered by Paseo's composer toolbar across all 9 built-in locales.
 * Strict whitelist guarantees we NEVER intercept "Stop agent", "Canceling agent", "Send message",
 * "Queue message", or Paseo's active native Voice Mode mute buttons.
 */
export const NATIVE_VOICE_MODE_LABELS = new Set<string>([
  "Enable Voice mode", // en
  "启用语音模式", // zh-CN
  "音声モードを有効にする", // ja
  "음성 모드 켜기", // ko
  "Habilitar el modo de voz", // es
  "Activer le mode vocal", // fr
  "Ativar modo de voz", // pt-BR
  "Включить голосовой режим", // ru
  "تمكين الوضع الصوتي", // ar
]);

export const NATIVE_DICTATION_LABELS = new Set<string>([
  "Start dictation",
  "Stop dictation", // en
  "开始听写",
  "停止听写", // zh-CN
  "音声入力を開始",
  "音声入力を停止", // ja
  "받아쓰기 시작",
  "받아쓰기 중지", // ko
  "Iniciar dictado",
  "detener el dictado", // es
  "Démarrer la dictée",
  "Arrêter la dictée", // fr
  "Iniciar ditado",
  "Parar ditado", // pt-BR
  "Начать диктовку",
  "Остановить диктовку", // ru
  "بدء الإملاء",
  "توقف عن الإملاء", // ar
]);

export const NATIVE_STOP_AGENT_LABELS = new Set<string>([
  "Stop agent",
  "Canceling agent", // en
  "停止智能体",
  "正在取消智能体", // zh-CN
  "エージェントを停止",
  "エージェントをキャンセル中", // ja
  "에이전트 중지",
  "에이전트 취소 중", // ko
  "detener agente",
  "Agente de cancelación", // es
  "Arrêter l’agent",
  "Arrêter l'agent",
  "Annulation de l’agent…",
  "Annulation de l'agent…", // fr
  "Parar agente",
  "Cancelando agente", // pt-BR
  "Остановить агента",
  "Отменить агента", // ru
  "توقف الوكيل",
  "وكيل الإلغاء", // ar
]);

export type NativeComposerButtonKind = "voice_mode" | "dictation";

export function classifyNativeButtonLabel(
  label: string | null | undefined,
): NativeComposerButtonKind | null {
  if (!label) return null;
  const trimmed = label.trim();
  if (NATIVE_VOICE_MODE_LABELS.has(trimmed)) return "voice_mode";
  if (NATIVE_DICTATION_LABELS.has(trimmed)) return "dictation";
  return null;
}

export function isNativeStopAgentLabel(label: string | null | undefined): boolean {
  if (!label) return false;
  return NATIVE_STOP_AGENT_LABELS.has(label.trim());
}
