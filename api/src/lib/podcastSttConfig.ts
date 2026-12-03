import type { UserPreferences } from "./userPreferences.js";
import { DEFAULT_AI_MODEL } from "./aiModels.js";
import type { PodcastSttProvider } from "./podcastStt.js";

export interface EffectivePodcastSttSelection {
  provider: PodcastSttProvider;
  model: string;
  requestedProvider: PodcastSttProvider;
  autoSelected: boolean;
}

const DEFAULT_OPENROUTER_STT_MODEL = "openai/gpt-4o-mini-transcribe";

function requestedProvider(preferences: UserPreferences): PodcastSttProvider {
  const provider = preferences?.podcast_stt?.provider;
  return provider === "gemini" || provider === "openrouter" ? provider : "xai";
}

function hasProviderKey(preferences: UserPreferences, provider: PodcastSttProvider): boolean {
  return typeof preferences?.api_keys?.[provider] === "string" && preferences.api_keys[provider].trim().length > 0;
}

/**
 * Podcast STT is strictly BYOK, but a stale/default provider selection should
 * not dead-end when the user has another compatible key saved. Prefer the
 * explicitly selected provider when usable; otherwise xAI -> Gemini -> OR.
 */
export function resolvePodcastSttSelection(preferences: UserPreferences): EffectivePodcastSttSelection {
  const requested = requestedProvider(preferences);
  const provider = hasProviderKey(preferences, requested)
    ? requested
    : (["xai", "gemini", "openrouter"] as PodcastSttProvider[]).find((candidate) => hasProviderKey(preferences, candidate)) || requested;
  const savedModel = String(preferences?.podcast_stt?.model || "").trim();
  const model = provider === "xai"
    ? "xai-stt"
    : provider === "gemini"
      ? (requested === "gemini" && savedModel && !savedModel.includes("/") ? savedModel : DEFAULT_AI_MODEL)
      : (requested === "openrouter" && savedModel.includes("/") ? savedModel : DEFAULT_OPENROUTER_STT_MODEL);
  return { provider, model, requestedProvider: requested, autoSelected: provider !== requested };
}
