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
import { boundedSpeechChunks, markdownToSpeechText, MAX_TTS_CHARS, TtsInputBudgetError, pcmToWav } from "./ttsAudio.js";
import { discussion, orderedSections } from "../recapAudio/script.js";
import type { AudioFormat } from "../recapAudio/config.js";
import { getModelPreference } from "./aiModels.js";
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
async function resolveTts(userId: string) {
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
    prefs,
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
  const label = typeLabels[digestType] || `${digestType.replace(/[_-]/g," ")} recap`;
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
  chunk: string,
  voice: string,
  apiKey: string,
  userId: string,
  model: string,
  keySource: KeySource,
  keyId: CredentialKeyId,
): Promise<Buffer> {
  const reservation = await reserveLLMBudget({
    userId, keySource, keyId, provider: "xai", model,
    feature: "podcast-tts", estimatedTokens: 0,
  });
  try {
    const res = await callLLMWithRetry(XAI_TTS_URL, {
      method: "POST", signal: AbortSignal.timeout(180_000),
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        text: chunk,
        voice_id: voice,
        text_normalization: true,
        language: "en",
        output_format: { codec: "mp3", sample_rate: 24000, bit_rate: 128000 },
      }),
    });
    if (!res.ok) { await res.body?.cancel(); throw new Error(`xAI TTS error: ${res.status}`); }
    const audio = Buffer.from(await res.arrayBuffer());
    await recordLLMUsage({
      userId, feature: "podcast-tts", model, provider: "xai", keySource, keyId,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, reservation,
    });
    return audio;
  } catch (err) {
    void releaseLLMBudget(reservation);
    throw err;
  }
}

/** OpenRouter audio model → raw PCM16. Audio output REQUIRES stream:true and
 *  only supports pcm16 there; the audio arrives as base64 delta pieces. The
 *  system prompt is load-bearing: without it the chat model RESPONDS to the
 *  text instead of reading it (verified — "Thank you for sharing that…"). */
async function synthesizeOpenRouterPcm(
  chunk: string, model: string, voice: string, apiKey: string, userId: string, keySource: KeySource, keyId: CredentialKeyId,
): Promise<Buffer> {
  const reservation = await reserveLLMBudget({
    userId, keySource, keyId, provider: "openrouter", model,
    feature: "podcast-tts", estimatedTokens: Math.ceil(chunk.length / 4) + 8192,
  });
  try {
    const res = await callLLMWithRetry(OPENROUTER_CHAT_URL, {
      method: "POST", signal: AbortSignal.timeout(180_000),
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
    if (!res.ok || !res.body) { await res.body?.cancel(); throw new Error(`OpenRouter TTS error: ${res.status}`); }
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
    const audio = Buffer.concat(b64.map(part => Buffer.from(part, "base64")));
    await recordLLMUsage({ userId, feature: "podcast-tts", model, provider: "openrouter", keySource, keyId, usage: normalizeUsage({ usage }), reservation });
    return audio;
  } catch (err) {
    void releaseLLMBudget(reservation);
    throw err;
  }
}

export async function generateEpisode(opts: {
  digestId: string;
  userId: string;
  digestType: string;
  markdown: string;
  createdAt: Date;
  format: AudioFormat;
  scriptModel?: string;
  deadlineMs?: number;
  checkLease: () => Promise<void>;
}) {
  const { digestId, userId, format } = opts;
  if (opts.markdown.length > MAX_TTS_CHARS) {
    throw new TtsInputBudgetError("recap exceeds the speech input limit.");
  }
  const cfg = await resolveTts(userId);
  const mp3 = cfg.provider === "xai";
  let turns: { text: string; voice: string }[];
  if (format.kind === "discussion") {
    const script = await discussion(
      userId,
      opts.scriptModel || getModelPreference(cfg.prefs, "digest"),
      orderedSections(opts.markdown, format.section_order),
      format,
      opts.checkLease,
      opts.deadlineMs,
    );
    turns = script.map(({ text, speaker }) => ({
      text,
      voice: format.hosts.find((host) => host.name === speaker)!.voice,
    }));
    if (turns.reduce((sum, turn) => sum + turn.text.length, 0) > MAX_TTS_CHARS) {
      throw new TtsInputBudgetError("episode exceeds the speech length limit.");
    }
  } else {
    const body = format.section_order.length
      ? orderedSections(opts.markdown, format.section_order, cfg.provider)
          .flatMap(({ heading, items }) => [heading, ...items]).filter(Boolean).join(mp3 ? " " : "\n")
      : markdownToSpeechText(opts.markdown, cfg.provider);
    if (!body) throw new TtsInputBudgetError("recap contains no speakable text.");
    const intro = spokenIntro(opts.digestType, opts.createdAt, cfg.timeZone);
    const fullText = mp3 ? `${intro} [long-pause] ${body}` : `${intro}\n\n${body}`;
    turns = boundedSpeechChunks(fullText, mp3 ? MAX_CHARS_XAI : MAX_CHARS_PCM)
      .map((text) => ({ text, voice: format.hosts[0].voice || cfg.voice }));
  }
  const ext = mp3 ? "mp3" : "wav";
  const contentType = mp3 ? "audio/mpeg" : "audio/wav";
  const style = (format.kind === "read_aloud" && format.prompt) || cfg.style;
  if (style) validateTtsSettings({ provider: cfg.provider, model: cfg.model, style });
  const parts: Buffer[] = [];
  let bytes = 0;
  for (const { text, voice } of turns) {
    await opts.checkLease();
    const part = mp3
      ? await synthesizeXai(text, voice, cfg.apiKey, userId, cfg.model, cfg.keySource, cfg.keyId)
      : cfg.provider === "gemini"
        ? await synthesizeGeminiPcm(text, cfg.model, voice, cfg.apiKey, userId, cfg.keySource, cfg.keyId, style)
        : await synthesizeOpenRouterPcm(text, cfg.model, voice, cfg.apiKey, userId, cfg.keySource, cfg.keyId);
    if (!part.length) throw new Error("Speech provider returned no audio");
    bytes += part.length;
    if (bytes > 192 * 1024 * 1024) throw new TtsInputBudgetError("episode exceeds the audio size limit.");
    parts.push(part);
  }
  await opts.checkLease();
  const frames = Buffer.concat(parts);
  const audioBuffer = mp3 ? frames : pcmToWav(frames);
  const durationSeconds = Math.round(frames.length / (mp3 ? 16000 : PCM_RATE * 2));
  const bucket = storage.bucket(storageBuckets.audio());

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
