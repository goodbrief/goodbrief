import { http } from "./http";
import type { TtsSettings } from "../../api/src/lib/ttsConfig";
export type { TtsSettings } from "../../api/src/lib/ttsConfig";
export { GEMINI_TTS_MODELS, TTS_DEFAULTS } from "../../api/src/lib/ttsConfig";
export interface TtsVoice { id: string; name: string; description: string; language: string; accent: string }
export function listTtsVoices(query: { search?: string; language?: string; accent?: string; page_token?: string }) {
  return http.get<{ voices: TtsVoice[]; next_page_token?: string }>("/api/tts/voices", { query, timeoutMs: 15000 });
}
export function previewTts(settings: TtsSettings, text: string) {
  return http.post<Blob>("/api/tts/preview", { ...settings, text }, { responseType: "blob", timeoutMs: 80000 });
}
