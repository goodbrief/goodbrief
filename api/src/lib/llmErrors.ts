/**
 * One place that turns a typed LLM failure into an HTTP status + message.
 *
 * LLMKeyRequiredError / LLMBudgetError / OwnerKeyLeakError all carry text the
 * user can act on ("add your own key in AI Settings", "adjust the cap"). Routes
 * used to catch them and return a generic 500 with "An unexpected error
 * occurred", throwing that guidance away — the single most common UX defect
 * found in the 2026-08-02 audit. Call this first in a catch block; a null
 * result means it's a genuine unexpected error, so keep your existing handling.
 */
import { LLMKeyRequiredError } from "./llmCredentials.js";
import { LLMBudgetError, OwnerKeyLeakError } from "./llmUsage.js";
import { LLMRateLimitError, LLMTransientError } from "./llm.js";

export type LLMErrorResponse = { status: 403 | 429 | 503; error: string };

export function asLLMErrorResponse(e: unknown): LLMErrorResponse | null {
  if (e instanceof LLMKeyRequiredError) return { status: 403, error: e.message };
  if (e instanceof OwnerKeyLeakError) return { status: 403, error: e.message };
  if (e instanceof LLMBudgetError) return { status: 429, error: e.message };
  if (e instanceof LLMRateLimitError) return { status: 429, error: "AI provider quota exhausted. Automatic work will retry; manual actions can be tried again." };
  if (e instanceof LLMTransientError) return { status: 503, error: "AI provider is temporarily unavailable. Automatic work will retry; manual actions can be tried again shortly." };
  return null;
}

/** Same mapping for background/cron paths, which report per-item reasons
 *  instead of HTTP codes. Returns the actionable text, or null. */
export function asLLMSkipReason(e: unknown): string | null {
  const mapped = asLLMErrorResponse(e);
  return mapped ? mapped.error : null;
}
