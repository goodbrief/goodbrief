import { http } from "./http";
export interface TtsSettings {
  provider?: "xai" | "gemini" | "openrouter";
  model?: string;
  voice?: string;
  style?: string;
}
export const GEMINI_TTS_MODELS = [
  { id: "gemini-3.1-flash-tts-preview", label: "Gemini 3.1 Flash TTS Preview (existing default)" },
  { id: "gemini-3.8-flash-lite-tts", label: "Gemini 3.8 Flash-Lite TTS · economical" },
  { id: "gemini-3.8-flash-tts", label: "Gemini 3.8 Flash TTS · expressive" },
];
export const modernGeminiTts = (model?: string) => model === "gemini-3.8-flash-tts" || model === "gemini-3.8-flash-lite-tts";
export interface TtsVoice { id: string; name: string; description: string; language: string; accent: string }
export function listTtsVoices(query: { search?: string; language?: string; accent?: string; page_token?: string }) {
  return http.get<{ voices: TtsVoice[]; next_page_token?: string }>("/api/tts/voices", { query, timeoutMs: 15000 });
}
export function previewTts(settings: TtsSettings, text: string) {
  return http.post<Blob>("/api/tts/preview", { ...settings, text }, { responseType: "blob", timeoutMs: 80000 });
}
