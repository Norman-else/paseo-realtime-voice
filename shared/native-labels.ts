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
