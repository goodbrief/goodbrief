import type { UserPreferences } from "./userPreferences.js";
import { queryOne } from "./db.js";
import { decryptPreferenceKeys } from "./providerKeyEncryption.js";

export type LLMProviderName = "gemini" | "openrouter";
export type AIProviderName = LLMProviderName | "xai";
export type KeySource = "global" | "custom" | "free";
/** Non-secret identifier used for per-key usage reporting. This deliberately
 *  describes purpose/ownership only and never stores a key value or hash. */
export type CredentialKeyId =
  | "own-gemini"
  | "own-gemini-grounding"
  | "own-openrouter"
  | "own-xai"
  // Historical IDs retained only so old usage rows keep readable labels.
  | "shared-free-gemini"
  | "shared-paid-gemini";
export type CredentialCapability = "standard" | "user-standard" | "paid-research" | "web-search" | "native-video" | "tts" | "stt";

export interface ResolvedLLMCredential {
  provider: AIProviderName;
  key: string;
  keySource: KeySource;
  keyId: CredentialKeyId;
}

export interface LLMQuotaFallback {
  model: string;
  credential: ResolvedLLMCredential;
  kind: "gemini-paid" | "openrouter";
}

export const OWNER_USER_ID = process.env.OWNER_USER_ID || "";

export class LLMKeyRequiredError extends Error {
  provider?: AIProviderName;
  credentialContext?: {
    userId: string;
    keySource: "custom";
    keyId: CredentialKeyId;
    model?: string;
    feature?: string;
  };

  constructor(message: string, context?: {
    provider: AIProviderName;
    userId: string;
    keyId: CredentialKeyId;
    model?: string;
    feature?: string;
  }) {
    super(message);
    this.name = "LLMKeyRequiredError";
    if (context) {
      this.provider = context.provider;
      this.credentialContext = {
        userId: context.userId,
        keySource: "custom",
        keyId: context.keyId,
        ...(context.model ? { model: context.model } : {}),
        ...(context.feature ? { feature: context.feature } : {}),
      };
    }
  }
}

export const BYOK_MESSAGE =
  "Add your own Gemini API key in AI Settings → API Keys — Google offers a free tier (aistudio.google.com/apikey).";

function missingLLMKey(
  opts: { userId?: string | null; model?: string; feature?: string },
  provider: AIProviderName,
  keyId: CredentialKeyId,
  message: string,
): LLMKeyRequiredError {
  return new LLMKeyRequiredError(message, opts.userId ? {
    provider,
    userId: opts.userId,
    keyId,
    model: opts.model,
    feature: opts.feature,
  } : undefined);
}

export async function getUserAIPreferences(userId: string) {
  const row = await queryOne(`SELECT preferences FROM profiles WHERE user_id = $1`, [userId]);
  return decryptPreferenceKeys(userId, row?.preferences);
}

/**
 * Ordered, user-owned fallbacks for a Gemini provider 429 or 503.
 *
 * This deliberately lives beside primary credential resolution so keys never
 * leak into callers and accounting always receives explicit key metadata. A
 * fallback is never inferred merely because a paid key exists: the user must
 * opt into paid-Gemini failover or enable an OpenRouter backup model. Legacy
 * profiles that predate the explicit OR switch remain enabled when a model is
 * present; an explicit false always wins and lets the model stay remembered.
 */
export function resolveGeminiQuotaFallbacks(opts: {
  preferences: UserPreferences;
  currentKey: string;
  currentModel: string;
  allowOpenRouter: boolean;
}): LLMQuotaFallback[] {
  const keys = opts.preferences?.api_keys || {};
  const fallback = opts.preferences?.ai_fallback || {};
  const result: LLMQuotaFallback[] = [];

  if (
    fallback.gemini_paid_on_429 === true
    && typeof keys.gemini_grounding === "string"
    && keys.gemini_grounding
    && keys.gemini_grounding !== opts.currentKey
  ) {
    result.push({
      model: opts.currentModel,
      kind: "gemini-paid",
      credential: {
        provider: "gemini",
        key: keys.gemini_grounding,
        keySource: "custom",
        keyId: "own-gemini-grounding",
      },
    });
  }

  const openRouterModel = typeof fallback.openrouter_model === "string"
    ? fallback.openrouter_model.trim()
    : "";
  const openRouterEnabled = fallback.openrouter_on_429 === true
    || (fallback.openrouter_on_429 === undefined && !!openRouterModel);
  if (opts.allowOpenRouter && openRouterEnabled && openRouterModel.includes("/") && keys.openrouter) {
    result.push({
      model: openRouterModel,
      kind: "openrouter",
      credential: {
        provider: "openrouter",
        key: keys.openrouter,
        keySource: "custom",
        keyId: "own-openrouter",
      },
    });
  }

  return result;
}

/**
 * The single credential-policy boundary for every AI provider.
 *
 * Resolution returns the key and its source together, so accounting never has
 * to infer ownership by re-reading and comparing secrets. `preferences` may be
 * supplied by a caller that already loaded the profile (TTS); all other paths
 * load it here.
 */
export async function resolveLLMCredential(
  opts: {
    provider: AIProviderName;
    userId?: string | null;
    capability?: CredentialCapability;
    model?: string;
    feature?: string;
  },
  preferences?: UserPreferences,
): Promise<ResolvedLLMCredential> {
  const capability = opts.capability || "standard";

  if (!opts.userId) {
    throw new Error("Authenticated AI credential resolution requires a userId");
  }

  const prefs = preferences ? await decryptPreferenceKeys(opts.userId, preferences) : await getUserAIPreferences(opts.userId);
  const keys = prefs.api_keys || {};

  if (capability === "stt") {
    if (opts.provider !== "xai" && opts.provider !== "openrouter" && opts.provider !== "gemini") {
      throw new Error("Speech-to-text credentials are supported through xAI direct, Gemini native, or OpenRouter");
    }
    const key = keys[opts.provider];
    if (!key) {
      const label = opts.provider === "xai" ? "xAI" : opts.provider === "gemini" ? "Gemini" : "OpenRouter";
      throw missingLLMKey(opts, opts.provider, `own-${opts.provider}` as CredentialKeyId,
        `Podcast transcription needs your own ${label} API key — add it in AI Settings → API Keys, or choose the other transcription provider.`,
      );
    }
    return { provider: opts.provider, key, keySource: "custom", keyId: `own-${opts.provider}` as CredentialKeyId };
  }

  if (capability === "user-standard") {
    if (opts.provider === "xai") throw new Error("xAI direct is not a text-generation provider");
    const key = keys[opts.provider];
    if (!key) {
      const label = opts.provider === "openrouter" ? "OpenRouter" : "Gemini";
      throw missingLLMKey(opts, opts.provider, `own-${opts.provider}` as CredentialKeyId,
        `Podcast AI processing needs your own ${label} API key — add it in AI Settings → API Keys, or select a model for a provider whose key you have added.`,
      );
    }
    return { provider: opts.provider, key, keySource: "custom", keyId: `own-${opts.provider}` as CredentialKeyId };
  }

  if (capability === "tts") {
    const key = keys[opts.provider];
    if (!key) {
      const label = opts.provider === "xai" ? "xAI" : opts.provider === "openrouter" ? "OpenRouter" : "Gemini";
      throw missingLLMKey(opts, opts.provider, `own-${opts.provider}` as CredentialKeyId,
        `Generated audio needs your own ${label} API key — add it in AI Settings → API Keys, or switch the text-to-speech provider there.`,
      );
    }
    return { provider: opts.provider, key, keySource: "custom", keyId: `own-${opts.provider}` as CredentialKeyId };
  }

  if (opts.provider === "xai") {
    throw new Error("xAI direct is currently supported only for speech-to-text and text-to-speech");
  }

  if (opts.provider === "openrouter") {
    if (!keys.openrouter) {
      throw missingLLMKey(opts, "openrouter", "own-openrouter",
        "This feature uses an OpenRouter model, but no OpenRouter API key is set. Add one in AI Settings → API Keys.",
      );
    }
    return { provider: "openrouter", key: keys.openrouter, keySource: "custom", keyId: "own-openrouter" };
  }

  if (capability === "web-search" || capability === "paid-research") {
    if (keys.gemini_grounding) {
      return { provider: "gemini", key: keys.gemini_grounding, keySource: "custom", keyId: "own-gemini-grounding" };
    }
    // New UI states the easier-to-understand inverse: a free-tier main key
    // cannot ground. Preserve the legacy positive flag so existing paid-main
    // users migrate without interruption.
    if (keys.gemini && (keys.gemini_free_tier === false || (keys.gemini_free_tier === undefined && keys.gemini_grounding_capable === true))) {
      return { provider: "gemini", key: keys.gemini, keySource: "custom", keyId: "own-gemini" };
    }
    throw missingLLMKey(opts, "gemini", "own-gemini-grounding",
      capability === "paid-research"
        ? "Followed-story research needs a paid Gemini key for planning, research and reports. Add it in AI Settings → API Keys, mark your billing-enabled main key as non-free-tier, or select an OpenRouter model. Free-tier keys are never used for story research."
        : "Web search needs paid search capability. Add a paid Gemini key in AI Settings → API Keys, mark the main Gemini key as non-free-tier, or switch this feature to an OpenRouter model (~$0.001/search).",
    );
  }

  if (keys.gemini) return { provider: "gemini", key: keys.gemini, keySource: "custom", keyId: "own-gemini" };
  throw missingLLMKey(opts, "gemini", "own-gemini", BYOK_MESSAGE);
}
