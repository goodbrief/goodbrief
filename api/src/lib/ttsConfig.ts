import { c0Controls } from "./controlCharacters.js";

const voiceSettingControls = new RegExp(String.raw`[${c0Controls}]`);
export type TtsProvider = "xai" | "gemini" | "openrouter";
export interface TtsSettings { provider?: TtsProvider; model?: string; voice?: string; style?: string }
// Deliberately unchanged: opting into a new model is a user decision.
export const TTS_DEFAULTS = {
  xai: { voice: "ara", model: "" },
  gemini: { voice: "Kore", model: "gemini-3.1-flash-tts-preview" },
  openrouter: { voice: "alloy", model: "openai/gpt-audio-mini" },
};
export const GEMINI_TTS_MODELS = [
  { id: "gemini-3.1-flash-tts-preview", label: "Gemini 3.1 Flash TTS Preview (existing default)", styles: false },
  { id: "gemini-3.8-flash-lite-tts", label: "Gemini 3.8 Flash-Lite TTS · economical", styles: true },
  { id: "gemini-3.8-flash-tts", label: "Gemini 3.8 Flash TTS · expressive", styles: true },
];
export function isModernGeminiTts(model: string): boolean {
  return model === "gemini-3.8-flash-tts" || model === "gemini-3.8-flash-lite-tts";
}
export class TtsValidationError extends Error {}
export function validateTtsSettings(value: unknown): asserts value is TtsSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TtsValidationError("Invalid speech settings.");
  const t = value as TtsSettings;
  if (t.provider !== undefined && !["xai", "gemini", "openrouter"].includes(t.provider)) throw new TtsValidationError("Choose a supported speech provider.");
  for (const [key, max] of [["model", 160], ["voice", 160], ["style", 300]] as const) {
    if (t[key] !== undefined && (typeof t[key] !== "string" || t[key].length > max || voiceSettingControls.test(t[key]))) throw new TtsValidationError(`Invalid speech ${key} (maximum ${max} characters).`);
  }
  if (t.model && !/^[a-zA-Z0-9._:/~-]+$/.test(t.model)) throw new TtsValidationError("Invalid speech model ID.");
  if (t.model && t.provider === "gemini" && t.model.includes("/")) throw new TtsValidationError("Choose a native Gemini speech model, not an OpenRouter ID.");
  if (t.model && t.provider === "openrouter" && !t.model.includes("/")) throw new TtsValidationError("OpenRouter speech models require a vendor/model ID.");
  if (t.voice && !/^[a-zA-Z0-9_-]+$/.test(t.voice)) throw new TtsValidationError("Invalid voice ID.");
  if (t.style && (t.provider !== "gemini" || !isModernGeminiTts(t.model || TTS_DEFAULTS.gemini.model))) throw new TtsValidationError("Delivery styles require Gemini 3.8 TTS.");
}
