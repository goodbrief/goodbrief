import { changedFields } from "./changedFields";
import type { UserPreferences } from "./preferencesApi";

const mergedGroups = new Set(["api_keys", "custom_prompts", "model_preferences", "llm_caps", "newsletter_config"]);

export function preferencePatch(before: UserPreferences, after: UserPreferences) {
  const patch = changedFields(before, after);
  for (const key of Object.keys(patch) as (keyof UserPreferences)[]) {
    const value = after[key];
    if (mergedGroups.has(key) && value && typeof value === "object") {
      const previous = before[key] as Record<string, unknown> | undefined;
      Object.assign(patch, { [key]: changedFields(previous ?? {}, value as Record<string, unknown>) });
    }
  }
  return patch;
}

// The legacy route replaces these objects. Edition and delivery editors share them.
export const sharedRecapGroups = ["recaps", "youtube_episode_recap", "podcast_episode_recap"] as const;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Apply only the draft's edits onto a fresh copy of the replacement group.
 * Arrays are ordered values. Removing a custom edition is an explicit deletion. */
function applyEdits(before: unknown, after: unknown, latest: unknown): unknown {
  if (!record(before) || !record(after) || !record(latest)) return after;
  const result = { ...latest };
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[field]) === JSON.stringify(after[field])) continue;
    if (!Object.prototype.hasOwnProperty.call(after, field)) delete result[field];
    else Object.defineProperty(result, field, {
      value: applyEdits(before[field], after[field], latest[field]), enumerable: true, writable: true, configurable: true,
    });
  }
  return result;
}

export function rebaseRecapPatch(patch: UserPreferences, before: UserPreferences, latest: UserPreferences) {
  const result = { ...patch };
  for (const key of sharedRecapGroups) {
    if (patch[key]) Object.assign(result, { [key]: applyEdits(before[key], patch[key], latest[key]) });
  }
  return result;
}
