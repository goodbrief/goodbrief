import { callLLMWithRetry } from "./llm.js";
import { resolveLLMCredential, type CredentialKeyId, type KeySource } from "./llmCredentials.js";
import { normalizeUsage, recordLLMUsage, releaseLLMBudget, reserveLLMBudget } from "./llmUsage.js";
import { audioToPcm, boundedSpeechChunks, pcmToWav } from "./ttsAudio.js";
import { GEMINI_TTS_MODELS, isModernGeminiTts, TTS_DEFAULTS, TtsValidationError, validateTtsSettings, type TtsSettings } from "./ttsConfig.js";

const BASE = "https://generativelanguage.googleapis.com/v1beta/";
export class TtsProviderError extends Error {
  constructor(public status: number) { super(`Gemini speech request failed (${status}). Check your saved Gemini key, model access and quota, then try again.`); }
}
export function geminiTtsRequest(text: string, model: string, voice: string, style = "") {
  if (isModernGeminiTts(model)) return { url: BASE + "interactions", body: {
    model, store: false,
    input: [{ type: "user_input", content: [{ type: "text", text,
      ...(style ? { annotations: [{ type: "speech_metadata", style }] } : {}),
    }] }],
    response_format: { type: "audio", mime_type: "audio/l16", sample_rate: 24000 },
    generation_config: { speech_config: [{ voice }] },
  } };
  return { url: BASE + `models/${encodeURIComponent(model)}:generateContent`, body: {
    contents: [{ parts: [{ text }] }], generationConfig: {
      responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
    },
  } };
}

export async function synthesizeGeminiPcm(text: string, model: string, voice: string, apiKey: string, userId: string, keySource: KeySource, keyId: CredentialKeyId, style = "", preview = false): Promise<Buffer> {
  const buffers: Buffer[] = [];
  for (const chunk of boundedSpeechChunks(text, 4000)) {
    const feature = preview ? "tts-preview" : "podcast-tts";
    const reservation = await reserveLLMBudget({ userId, keySource, keyId, provider: "gemini", model, feature, estimatedTokens: Math.ceil(chunk.length / 4) + (preview ? 4096 : 16384) });
    let settled = false;
    try {
      const request = geminiTtsRequest(chunk, model, voice, style);
      const res = await callLLMWithRetry(request.url, {
        method: "POST", headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify(request.body), signal: AbortSignal.timeout(preview ? 70_000 : 180_000),
      }, preview ? 0 : 3);
      if (!res.ok) { await res.body?.cancel(); throw new TtsProviderError(res.status); }
      const data = await res.json();
      // Billable responses count even if audio is malformed/incomplete.
      await recordLLMUsage({ userId, feature, model, provider: "gemini", keySource, keyId, usage: normalizeUsage(data), reservation });
      settled = true;
      let parts: { data: string; mime: string }[];
      if (isModernGeminiTts(model)) {
        if (data.status !== "completed") throw new Error("Gemini TTS response incomplete");
        parts = (data.steps || []).filter((s) => s.type === "model_output").flatMap((s) => s.content || [])
          .filter((p) => p.type === "audio" && p.data).map((p) => ({ data: p.data, mime: p.mime_type || "" }));
      } else {
        const candidate = data.candidates?.[0];
        if (candidate?.finishReason && candidate.finishReason !== "STOP") throw new Error("Gemini TTS response incomplete");
        parts = (candidate?.content?.parts || []).filter((p) => p.inlineData?.data).map((p) => ({ data: p.inlineData.data, mime: p.inlineData.mimeType || "" }));
      }
      if (!parts.length) throw new Error("Gemini TTS returned no audio");
      for (const p of parts) buffers.push(audioToPcm(Buffer.from(p.data, "base64"), p.mime));
    } catch (err) {
      if (!settled) await releaseLLMBudget(reservation);
      throw err;
    }
  }
  return Buffer.concat(buffers);
}

export async function previewGeminiTts(userId: string, settings: TtsSettings, text: string): Promise<Buffer> {
  validateTtsSettings(settings);
  if (settings.provider !== "gemini") throw new TtsValidationError("Voice previews currently support native Gemini TTS.");
  const model = settings.model || TTS_DEFAULTS.gemini.model;
  if (!GEMINI_TTS_MODELS.some(m => m.id === model)) throw new TtsValidationError("Select a listed Gemini TTS model for the preview.");
  const credential = await resolveLLMCredential({ provider: "gemini", userId, model, capability: "tts", feature: "tts-preview" });
  return pcmToWav(await synthesizeGeminiPcm(text, model, settings.voice || "Kore", credential.key, userId, credential.keySource, credential.keyId, settings.style || "", true));
}

/** Prebuilt voices only: no custom/private voice data or cross-user cache. */
export async function listGeminiVoices(userId: string, filters: { search?: string; language?: string; accent?: string; page_token?: string }) {
  const credential = await resolveLLMCredential({ provider: "gemini", userId, capability: "tts", feature: "tts-voices" });
  const params = new URLSearchParams({ type: "prebuilt", page_size: "50" });
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key === "language" ? "language_code" : key, value);
  const res = await fetch(BASE + "voices?" + params, { headers: { "x-goog-api-key": credential.key }, signal: AbortSignal.timeout(12_000) });
  if (!res.ok) { await res.body?.cancel(); throw new TtsProviderError(res.status); }
  const data = await res.json();
  return { voices: (data.voices || []).filter((v) => v.type === "prebuilt").slice(0, 50).map((v) => ({
    id: String(v.id), name: String(v.display_name || v.id), description: String(v.description || ""),
    language: String(v.language_code || ""), accent: String(v.accent || ""),
  })), next_page_token: typeof data.next_page_token === "string" ? data.next_page_token : undefined };
}
