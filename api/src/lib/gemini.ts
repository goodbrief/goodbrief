import type { GeminiPart } from "./llm.js";
import { queryOne } from "./db.js";
import { DEFAULT_PROMPTS } from "./prompts.js";
import { callLLM, callLLMWithRetry, isRetryableLLMError, LLMProviderError, LLMRateLimitError, LLMTransientError } from "./llm.js";
import { resolveGeminiQuotaFallbacks, resolveLLMCredential, getUserAIPreferences, type CredentialCapability, type ResolvedLLMCredential } from "./llmCredentials.js";
import { LLMBudgetError, reserveLLMBudget, releaseLLMBudget, recordLLMUsage, normalizeUsage } from "./llmUsage.js";
import { getModelPreference } from "./aiModels.js";
import { appendRecapOutputLanguage } from "./recapLanguage.js";

/** Get model preference for a specific task. */
export async function getModelPref(
  userId: string,
  task: string,
  fallback?: string,
): Promise<string> {
  const profile = await queryOne(
    `SELECT preferences FROM profiles WHERE user_id = $1`,
    [userId],
  );
  return getModelPreference(profile?.preferences, task, fallback);
}

/** Get user preferences JSON. */
export async function getUserPrefs(userId: string) {
  return getUserAIPreferences(userId);
}

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** Get the YouTube summary prompt — user custom or default. */
export async function getYouTubeSummaryPrompt(userId: string): Promise<string> {
  const prefs = await getUserPrefs(userId);
  const custom = prefs.youtube_episode_recap?.customPrompt?.trim();
  return appendRecapOutputLanguage(custom || DEFAULT_PROMPTS.youtube_episode, prefs.recap_output_language);
}

/** Get the podcast transcript-summary prompt — user custom or default. */
export async function getPodcastSummaryPrompt(userId: string): Promise<string> {
  const prefs = await getUserPrefs(userId);
  const custom = prefs.podcast_episode_recap?.customPrompt?.trim();
  return custom || DEFAULT_PROMPTS.podcast_episode;
}

/**
 * Text generation, provider-agnostic. Delegates to the LLM layer (callLLM), which routes by
 * model name (gemini* → Gemini native, vendor/model → OpenRouter). Signature kept stable so
 * existing callers are unchanged but automatically gain provider switching.
 */
export async function callGemini(opts: {
  model: string;
  messages: ChatMessage[];
  userId: string; // required so the authenticated user's credential policy applies
  temperature?: number; // accepted for call-site compat; not used — modern models are tuned for defaults
  feature?: string; // usage-tracking label (see llmUsage.ts)
  executionMode?: "interactive" | "automatic";
  allowQuotaFallback?: boolean;
}): Promise<string> {
  const system = opts.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n") || undefined;
  const messages = opts.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));
  const res = await callLLM({ model: opts.model, system, messages, userId: opts.userId, feature: opts.feature, executionMode: opts.executionMode, allowQuotaFallback: opts.allowQuotaFallback });
  return res.text;
}

/** Call Gemini with SSE streaming (for YouTube summarization).
 *  Two-tier media resolution: default first (higher visual fidelity, ~1h YouTube
 *  cap), retry with MEDIA_RESOLUTION_LOW on 400 when the request carries media
 *  (~3h cap, ~3x fewer tokens per frame). Retry is skipped for text-only 400s
 *  since lowering resolution can't fix those. */
interface NativeGeminiStreamRequest {
  model: string;
  system?: string;
  contents: { role?: string; parts?: GeminiPart[] }[];
  feature?: string;
  signal?: AbortSignal;
  executionMode?: "interactive" | "automatic";
  allowQuotaFallback?: boolean;
  /** Coverage-only selector for an already-resolved credential purpose. */
  diagnosticKeyId?: ResolvedLLMCredential["keyId"];
}

async function callNativeGeminiStream(
  opts: NativeGeminiStreamRequest & { userId?: string },
  capability: CredentialCapability,
): Promise<string> {
  // OpenRouter slugs (vendor/model) can't be used here: this path exists for
  // video/media fileData (YouTube), which requires the NATIVE Gemini API.
  // The UI and the preferences endpoint both block this; fail loudly if a
  // slug slips through anyway (no silent fallback).
  if (opts.model.includes("/")) {
    throw new Error(`callGeminiStream: OpenRouter model "${opts.model}" is not usable here — video analysis requires the native Gemini API.`);
  }
  const preferences = opts.userId ? await getUserAIPreferences(opts.userId) : undefined;
  const primary = await resolveLLMCredential({
    provider: "gemini",
    userId: opts.userId,
    capability,
    model: opts.model,
    feature: opts.feature,
  }, preferences);
  const availableCredentials: ResolvedLLMCredential[] = [primary];
  if (opts.userId && opts.allowQuotaFallback !== false) {
    availableCredentials.push(...resolveGeminiQuotaFallbacks({
      preferences,
      currentKey: primary.key,
      currentModel: opts.model,
      allowOpenRouter: false,
    }).filter((fallback) => fallback.kind === "gemini-paid").map((fallback) => fallback.credential));
  }
  const credentials = opts.diagnosticKeyId
    ? availableCredentials.filter((credential) => credential.keyId === opts.diagnosticKeyId)
    : availableCredentials;
  if (!credentials.length) throw new Error(`Coverage route ${opts.diagnosticKeyId} is not available for ${opts.model}`);
  const textChars = (opts.system?.length || 0) + JSON.stringify(opts.contents, (_key, value) =>
    typeof value === "string" && value.length > 10_000 ? `[media:${value.length}]` : value,
  ).length;
  const estimatedTokens = Math.ceil(textChars / 4) + (opts.contents.some((c) => c.parts?.some((p) => p.fileData)) ? 250_000 : 32_768);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${opts.model}:streamGenerateContent?alt=sse`;
  const hasMedia = opts.contents.some(
    (c) =>
      Array.isArray(c.parts) &&
      c.parts.some((p) => p.fileData || p.inlineData),
  );

  const send = async (key: string, maxRetries: number, mediaResolution?: string) => {
    const body: Record<string, unknown> = { contents: opts.contents };
    if (opts.system) body.system_instruction = { parts: [{ text: opts.system }] };
    if (mediaResolution) body.generationConfig = { mediaResolution };
    const r = await callLLMWithRetry(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
      },
      body: JSON.stringify(body),
      signal: opts.signal,
    }, maxRetries);
    return { r, text: await r.text() };
  };

  let activeCredential: ResolvedLLMCredential | null = null;
  let reservation: Awaited<ReturnType<typeof reserveLLMBudget>> | null = null;
  let res: Response | null = null;
  let responseText = "";
  let lastError: unknown = null;
  for (let index = 0; index < credentials.length; index++) {
    const credential = credentials[index];
    let currentReservation: Awaited<ReturnType<typeof reserveLLMBudget>>;
    try {
      currentReservation = await reserveLLMBudget({
        userId: opts.userId, keySource: credential.keySource, keyId: credential.keyId,
        provider: "gemini", model: opts.model, feature: opts.feature, estimatedTokens,
      });
    } catch (err) {
      if (err instanceof LLMBudgetError && credential.keySource === "free" && index < credentials.length - 1) {
        lastError = err;
        continue;
      }
      throw err;
    }
    try {
      if (index > 0) console.warn(`[llm-fallback] ${opts.feature || "native-video"}: retrying native Gemini via paid backup key`);
      const maxRetries = index < credentials.length - 1 ? 0 : opts.executionMode === "automatic" ? 3 : 0;
      let response = await send(credential.key, maxRetries);
      if (!response.r.ok && response.r.status === 429) throw new LLMRateLimitError("gemini", response.text.slice(0, 500), {
        userId: opts.userId, keySource: credential.keySource, keyId: credential.keyId,
        model: opts.model, feature: opts.feature,
      });
      if (!response.r.ok && response.r.status === 503) throw new LLMTransientError("gemini", response.text.slice(0, 500), {
        userId: opts.userId, keySource: credential.keySource, keyId: credential.keyId,
        model: opts.model, feature: opts.feature,
      });
      if (!response.r.ok && response.r.status === 400 && hasMedia) {
        const low = await send(credential.key, maxRetries, "MEDIA_RESOLUTION_LOW");
        if (!low.r.ok && low.r.status === 429) throw new LLMRateLimitError("gemini", low.text.slice(0, 500), {
          userId: opts.userId, keySource: credential.keySource, keyId: credential.keyId,
          model: opts.model, feature: opts.feature,
        });
        if (!low.r.ok && low.r.status === 503) throw new LLMTransientError("gemini", low.text.slice(0, 500), {
          userId: opts.userId, keySource: credential.keySource, keyId: credential.keyId,
          model: opts.model, feature: opts.feature,
        });
        if (low.r.ok) response = low;
      }
      if (!response.r.ok) throw new LLMProviderError("gemini", response.r.status, response.text.slice(0, 500), {
        userId: opts.userId, keySource: credential.keySource, keyId: credential.keyId,
        model: opts.model, feature: opts.feature,
      }, "stream");
      activeCredential = credential;
      reservation = currentReservation;
      res = response.r;
      responseText = response.text;
      break;
    } catch (err) {
      await releaseLLMBudget(currentReservation);
      lastError = err;
      if (isRetryableLLMError(err) && index < credentials.length - 1) continue;
      throw err;
    }
  }
  if (!res || !activeCredential || !reservation) throw lastError || new Error("Gemini stream failed without an available credential");

  let summary = "";
  let lastUsage: Parameters<typeof normalizeUsage>[0] = null; // final SSE chunk carries usageMetadata
  for (const line of responseText.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const jsonStr = line.slice(6).trim();
    if (!jsonStr || jsonStr === "[DONE]") continue;
    try {
      const parsed = JSON.parse(jsonStr);
      if (parsed.usageMetadata) lastUsage = parsed;
      const parts = parsed.candidates?.[0]?.content?.parts;
      if (parts) {
        for (const p of parts) {
          if (p.text) summary += p.text;
        }
      }
    } catch {
      /* skip unparseable chunks */
    }
  }

  await recordLLMUsage({
    userId: opts.userId, feature: opts.feature, model: opts.model, provider: "gemini",
    keySource: activeCredential.keySource, keyId: activeCredential.keyId, usage: normalizeUsage(lastUsage), reservation,
  });
  return summary;
}

/** Native Gemini video/media path for an authenticated user. */
export async function callGeminiStream(
  opts: NativeGeminiStreamRequest & { userId: string },
): Promise<string> {
  return callNativeGeminiStream(opts, "native-video");
}
