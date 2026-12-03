export const DEFAULT_RECAP_OUTPUT_LANGUAGE = "en";

export const RECAP_OUTPUT_LANGUAGES = [
  { code: "en", label: "English", instructionName: "English" },
  { code: "de", label: "German", instructionName: "German" },
  { code: "fr", label: "French", instructionName: "French" },
  { code: "it", label: "Italian", instructionName: "Italian" },
  { code: "es", label: "Spanish", instructionName: "Spanish" },
  { code: "pt", label: "Portuguese", instructionName: "Portuguese" },
  { code: "nl", label: "Dutch", instructionName: "Dutch" },
] as const;

export type RecapOutputLanguage = (typeof RECAP_OUTPUT_LANGUAGES)[number]["code"];

/** Keep the runtime policy closed and predictable even if preferences were
 * edited by an older client or directly in the database. Regional BCP-47 tags
 * inherit their supported base language; everything else falls back to English. */
export function normalizeRecapOutputLanguage(value: unknown): RecapOutputLanguage {
  if (typeof value !== "string") return DEFAULT_RECAP_OUTPUT_LANGUAGE;
  const normalized = value.trim().toLowerCase().replace(/_/g, "-");
  const base = normalized.split("-", 1)[0];
  const match = RECAP_OUTPUT_LANGUAGES.find((language) => language.code === base);
  return match?.code || DEFAULT_RECAP_OUTPUT_LANGUAGE;
}

export function recapOutputLanguageInstruction(value: unknown): string {
  const code = normalizeRecapOutputLanguage(value);
  const language = RECAP_OUTPUT_LANGUAGES.find((entry) => entry.code === code)!;
  return `OUTPUT LANGUAGE — MANDATORY. This overrides the language of the source material and any conflicting language cues:
- Write the entire response in ${language.instructionName}.
- Use ${language.instructionName} for every heading, bullet, summary, analysis, and explanatory sentence, even when most or all sources are in another language.
- Preserve proper names, official company/product names, and genuinely verbatim quotations in their original language when accuracy requires it.
- Do not switch the surrounding prose to the source language.`;
}

/** Append at call time rather than mutating the user's editable prompt. Keeping
 * this last makes the setting apply equally to defaults and frozen custom prompts. */
export function appendRecapOutputLanguage(prompt: string, value: unknown): string {
  return `${prompt.trimEnd()}\n\n${recapOutputLanguageInstruction(value)}`;
}

export function publicRecapOutputLanguages(): Array<{ code: RecapOutputLanguage; label: string }> {
  return RECAP_OUTPUT_LANGUAGES.map(({ code, label }) => ({ code, label }));
}
