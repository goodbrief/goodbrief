import type { UserPreferences } from "./userPreferences.js";
import { adapterPrompts, adapterRecaps } from "../adapters/registry.js";
export const DEFAULT_AI_MODEL = "gemini-3.8-flash";

/** Canonical runtime defaults for every model preference exposed in Settings. */
export const DEFAULT_MODEL_PREFERENCES: Record<string, string> = {
  digest: DEFAULT_AI_MODEL,
  morning: DEFAULT_AI_MODEL,
  evening: DEFAULT_AI_MODEL,
  ...Object.fromEntries(adapterRecaps.map(r => [r.id, DEFAULT_AI_MODEL])),
  article_content: DEFAULT_AI_MODEL,
  article_ai_chat: DEFAULT_AI_MODEL,
  story_clusters: "gemini-3.1-flash-lite",
  dataset_suggestion: DEFAULT_AI_MODEL,
  story_summary: DEFAULT_AI_MODEL,
  dataset_enrichment: DEFAULT_AI_MODEL,
  crawler_diff: DEFAULT_AI_MODEL,
  crawler_schema_proposal: DEFAULT_AI_MODEL,
  youtube_summary: DEFAULT_AI_MODEL,
  podcast_summary: DEFAULT_AI_MODEL,
  pdf_import: DEFAULT_AI_MODEL,
  attachment_ocr: DEFAULT_AI_MODEL,
  publication_summary: DEFAULT_AI_MODEL,
  ...Object.fromEntries(Object.keys(adapterPrompts).map(key => [key, DEFAULT_AI_MODEL])),
};

export function getModelPreference(
  preferences: UserPreferences,
  feature: string,
  fallback = DEFAULT_MODEL_PREFERENCES[feature] || DEFAULT_AI_MODEL,
): string {
  return preferences?.model_preferences?.[feature] || fallback;
}

export function getRecapModelPreference(preferences: UserPreferences, digestType: string): string {
  return preferences?.model_preferences?.[digestType]
    || preferences?.model_preferences?.digest
    || DEFAULT_AI_MODEL;
}
