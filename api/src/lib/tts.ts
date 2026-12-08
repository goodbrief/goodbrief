import { userTimeZone } from "./scheduleTimeZone.js";
import { scheduleTimeZone } from "./cloudResources.js";
import { storageBuckets } from "./storageBuckets.js";
import { adapterRecaps } from "../adapters/registry.js";
/**
 * Text-to-Speech for podcast audio from digest content — per-user provider
 * choice (xai | gemini | openrouter), billed strictly to the user's OWN keys
 * (preferences.api_keys.{xai,gemini,openrouter}; no shared fallback).
 *
 * Output formats differ per provider (all live-verified 2026-07-22):
 *  - xAI Grok TTS returns ready MP3 (24kHz/128kbps)            → stored .mp3
 *  - Gemini legacy TTS uses GenerateContent; opt-in 3.8 uses Interactions.
 *    Raw PCM or complete WAV is normalized to PCM16 24kHz mono → WAV-wrapped
 *  - OpenRouter audio models (openai/gpt-audio-mini) REQUIRE stream:true and
 *    then only emit pcm16 (24kHz mono)                          → WAV-wrapped
 * The WAV header is written in pure JS — no encoder dependency.
 */
import { Storage } from "@google-cloud/storage";
import { randomUUID } from "node:crypto";
import { boundedSpeechChunks, markdownToSpeechText, pcmToWav } from "./ttsAudio.js";
import { synthesizeGeminiPcm } from "./ttsGemini.js";
import { TTS_DEFAULTS, type TtsProvider, validateTtsSettings } from "./ttsConfig.js";
export type { TtsProvider } from "./ttsConfig.js";
import { callLLMWithRetry } from "./llm.js";
import { getUserAIPreferences, resolveLLMCredential, type CredentialKeyId, type KeySource } from "./llmCredentials.js";
import { reserveLLMBudget, releaseLLMBudget, recordLLMUsage, normalizeUsage } from "./llmUsage.js";
import { privateRecapAudioReference } from "./recapAudioStorage.js";

const XAI_TTS_URL = "https://api.x.ai/v1/tts";
const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
const MAX_CHARS_XAI = 15000;
// Gemini TTS / OR audio models cap audio length per request — chunk small and
// concatenate the raw PCM (identical rate/mono, so Buffer.concat is valid).
const MAX_CHARS_PCM = 4000;
const PCM_RATE = 24000;


const storage = new Storage();

/** Per-user TTS config: provider/voice from preferences.tts; the key comes
 *  strictly from the user's own api_keys — LLMKeyRequiredError otherwise. */
async function resolveTts(userId: string): Promise<{ timeZone: string; provider: TtsProvider; voice: string; model: string; style: string; apiKey: string; keySource: KeySource; keyId: CredentialKeyId }> {
  const prefs = await getUserAIPreferences(userId);
  const t = prefs.tts || {};
  validateTtsSettings(t);
  const keys = prefs.api_keys || {};
  // Explicit choice wins; otherwise auto-pick the provider the user actually
  // has a key for (xai → gemini → openrouter), so a Gemini-only user gets
  // working audio with zero TTS setup.
  const provider: TtsProvider =
    t.provider === "xai" || t.provider === "gemini" || t.provider === "openrouter"
      ? t.provider
      : keys.xai ? "xai" : keys.gemini ? "gemini" : keys.openrouter ? "openrouter" : "xai";
  const credential = await resolveLLMCredential({
    provider,
    userId,
    capability: "tts",
    model: t.model || TTS_DEFAULTS[provider].model,
    feature: "podcast-tts",
  }, prefs);
  return {
    provider,
    timeZone: userTimeZone(prefs, scheduleTimeZone),
    voice: t.voice || TTS_DEFAULTS[provider].voice,
    model: t.model || TTS_DEFAULTS[provider].model,
    style: t.style || "",
    apiKey: credential.key,
    keySource: credential.keySource,
    keyId: credential.keyId,
  };
}

/** Format a digest type + date as a spoken intro. */
export function spokenIntro(digestType: string, createdAt: Date, timeZone = scheduleTimeZone): string {
  const typeLabels: Record<string, string> = {
    morning: "morning briefing",
    evening: "evening recap",
    ...Object.fromEntries(adapterRecaps.map(r => [r.id, r.title.toLowerCase()])),
    youtube_episode: "YouTube episode briefing",
    podcast_episode: "podcast episode briefing",
  };
  const label = typeLabels[digestType] || `${digestType} recap`;
  const dateStr = createdAt.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone,
  });
  return `Here is your ${label} for ${dateStr}.`;
}

/** xAI Grok TTS → MP3. */
async function synthesizeXai(
  text: string,
  voice: string,
  apiKey: string,
  userId: string,
  model: string,
  keySource: KeySource,
  keyId: CredentialKeyId,
): Promise<Buffer> {
  const buffers: Buffer[] = [];
  for (const chunk of boundedSpeechChunks(text, MAX_CHARS_XAI)) {
    const reservation = await reserveLLMBudget({
      userId, keySource, keyId, provider: "xai", model,
      feature: "podcast-tts", estimatedTokens: 0,
    });
    try {
      const res = await callLLMWithRetry(XAI_TTS_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          text: chunk,
          voice_id: voice,
          language: "en",
          output_format: { codec: "mp3", sample_rate: 24000, bit_rate: 128000 },
        }),
      });
      if (!res.ok) throw new Error(`xAI TTS error: ${res.status} ${await res.text()}`);
      buffers.push(Buffer.from(await res.arrayBuffer()));
      await recordLLMUsage({
        userId, feature: "podcast-tts", model, provider: "xai", keySource, keyId,
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, reservation,
      });
    } catch (err) {
      void releaseLLMBudget(reservation);
      throw err;
    }
  }
  return Buffer.concat(buffers);
}

/** OpenRouter audio model → raw PCM16. Audio output REQUIRES stream:true and
 *  only supports pcm16 there; the audio arrives as base64 delta pieces. The
 *  system prompt is load-bearing: without it the chat model RESPONDS to the
 *  text instead of reading it (verified — "Thank you for sharing that…"). */
async function synthesizeOpenRouterPcm(
  text: string, model: string, voice: string, apiKey: string, userId: string, keySource: KeySource, keyId: CredentialKeyId,
): Promise<Buffer> {
  const buffers: Buffer[] = [];
  for (const chunk of boundedSpeechChunks(text, MAX_CHARS_PCM)) {
    const reservation = await reserveLLMBudget({
      userId, keySource, keyId, provider: "openrouter", model,
      feature: "podcast-tts", estimatedTokens: Math.ceil(chunk.length / 4) + 8192,
    });
    try {
      const res = await callLLMWithRetry(OPENROUTER_CHAT_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          modalities: ["text", "audio"],
          audio: { voice, format: "pcm16" },
          stream: true,
          messages: [
            { role: "system", content: "You are a text-to-speech engine. When given text, speak it word for word exactly as written. Never respond, never comment, never add or change anything." },
            { role: "user", content: `Repeat exactly: ${chunk}` },
          ],
        }),
      });
      if (!res.ok || !res.body) throw new Error(`OpenRouter TTS error: ${res.status} ${await res.text()}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const b64: string[] = [];
      let usage: Record<string, unknown> = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data: ") || t === "data: [DONE]") continue;
          try {
            const ch = JSON.parse(t.slice(6));
            const a = ch.choices?.[0]?.delta?.audio;
            if (a?.data) b64.push(a.data);
            if (ch.usage) usage = ch.usage;
          } catch { /* partial SSE line */ }
        }
      }
      if (!b64.length) throw new Error("OpenRouter TTS returned no audio");
      buffers.push(Buffer.concat(b64.map(part => Buffer.from(part, "base64"))));
      await recordLLMUsage({ userId, feature: "podcast-tts", model, provider: "openrouter", keySource, keyId, usage: normalizeUsage({ usage }), reservation });
    } catch (err) {
      void releaseLLMBudget(reservation);
      throw err;
    }
  }
  return Buffer.concat(buffers);
}

/**
 * Generate podcast audio for a digest and upload to GCS.
 * Returns metadata for storing in the digests table.
 */
export async function generateDigestAudio(
  digestId: string,
  userId: string,
  digestType: string,
  markdownText: string,
  createdAt: Date,
): Promise<{ audioUrl: string; durationSeconds: number; fileSize: number }> {
  const bucket = storage.bucket(storageBuckets.audio());
  const cfg = await resolveTts(userId);
  const intro = spokenIntro(digestType, createdAt, cfg.timeZone);
  const body = markdownToSpeechText(markdownText, cfg.provider);
  const fullText = cfg.provider === "xai" ? `${intro} [long-pause] ${body}` : `${intro}\n\n${body}`;
  // Validate overall narration length and chunk cap before any paid provider call.
  boundedSpeechChunks(fullText, cfg.provider === "xai" ? MAX_CHARS_XAI : MAX_CHARS_PCM);

  let audioBuffer: Buffer;
  let ext: "mp3" | "wav";
  let contentType: string;
  let durationSeconds: number;

  // Guard EVERY provider, not just the metered ones: xAI TTS is the auto-picked
  // default when an xai key exists and is the priciest feature per character.
  // xAI returns no token counts, so it is recorded as a zero-token paid call;
  // the request cap and tripwire still apply per chunk.
  const ttsKeySource = cfg.keySource;
  if (cfg.provider === "xai") {
    audioBuffer = await synthesizeXai(
      fullText, cfg.voice, cfg.apiKey, userId, cfg.model, ttsKeySource, cfg.keyId,
    );
    ext = "mp3";
    contentType = "audio/mpeg";
    durationSeconds = Math.round(audioBuffer.length / 16000); // 128kbps → 16KB/s
  } else {
    const keySource = ttsKeySource;
    const pcm = cfg.provider === "gemini"
      ? await synthesizeGeminiPcm(fullText, cfg.model, cfg.voice, cfg.apiKey, userId, keySource, cfg.keyId, cfg.style)
      : await synthesizeOpenRouterPcm(fullText, cfg.model, cfg.voice, cfg.apiKey, userId, keySource, cfg.keyId);
    durationSeconds = Math.round(pcm.length / (PCM_RATE * 2));
    audioBuffer = pcmToWav(pcm);
    ext = "wav";
    contentType = "audio/wav";
  }

  // A superseded request must never overwrite the bytes of a newer saved episode.
  const gcsPath = `${userId}/${digestId}-${randomUUID()}.${ext}`;
  const file = bucket.file(gcsPath);
  await file.save(audioBuffer, {
    contentType,
    metadata: { cacheControl: "private, no-store" },
    preconditionOpts: { ifGenerationMatch: 0 },
  });

  const audioUrl = privateRecapAudioReference(gcsPath);
  return { audioUrl, durationSeconds, fileSize: audioBuffer.length };
}
