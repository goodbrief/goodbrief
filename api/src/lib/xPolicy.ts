import type { FeedConfig } from "../feeds/types.js";
import { createHash } from "node:crypto";
import { shouldRunSince } from "../feeds/schedule.js";

export type XPolling = { frequency: "hourly" | "twice_daily" | "daily" | "manual"; hours?: number[] };
export const DEFAULT_X_NEWS_POLLING: XPolling = { frequency: "twice_daily", hours: [5, 16] };

/** Shared by UI routes, MCP and the adapters. Internal progress is never writable. */
export function validateXConfig(config: FeedConfig, patch = config, internal = false): string | null {
  if (!internal && ("x_news_state" in patch || "x_last_success_at" in patch)) return "X sync progress is managed by GoodBrief.";
  if ("x_polling" in patch && config.x_polling !== undefined) {
    const p = config.x_polling;
    if (!p || typeof p !== "object" || Array.isArray(p) ||
        Object.keys(p).some(k => !["frequency", "hours"].includes(k)) ||
        !["hourly", "twice_daily", "daily", "manual"].includes(p.frequency)) return "Choose a valid X polling frequency.";
    const count = p.frequency === "twice_daily" ? 2 : p.frequency === "daily" ? 1 : 0;
    if (p.hours !== undefined && (!Array.isArray(p.hours) || p.hours.length !== count ||
        p.hours.some((h: unknown) => !Number.isInteger(h) || Number(h) < 0 || Number(h) > 23) || new Set(p.hours).size !== count)) {
      return "Choose distinct polling hours from 0 to 23.";
    }
  }
  if ("news_freshness" in patch && config.news_freshness !== undefined && !["complete", "recent"].includes(config.news_freshness)) return "Choose full or recent X News coverage.";
  if ("max_results" in patch && config.max_results !== undefined && (!Number.isInteger(config.max_results) || config.max_results < 1 || config.max_results > 100)) return "X News results must be between 1 and 100.";
  if ("news_posts_per_story" in patch && config.news_posts_per_story !== undefined && (!Number.isInteger(config.news_posts_per_story) || config.news_posts_per_story < 0 || config.news_posts_per_story > 10)) return "Posts per story must be between 0 and 10.";
  return null;
}

export function xSyncDue(config: FeedConfig, now: Date, lastSuccess?: Date | string | null): boolean {
  // Legacy sources retain their cadence until explicitly changed; new sources
  // get the economical default in the shared creation paths.
  const p = config.x_polling || { frequency: "hourly" };
  if (p.frequency === "manual") return false;
  if (p.frequency === "hourly") return shouldRunSince({ frequency: "hourly" }, now, lastSuccess);
  const hours = p.hours || (p.frequency === "daily" ? [5] : [5, 16]);
  return hours.some(hour => shouldRunSince({ frequency: "daily", hour }, now, lastSuccess));
}

export function xNewsWindow(config: FeedConfig, now: Date) {
  const queryHash = createHash("sha256").update(String(config.news_query || "").trim()).digest("hex");
  const state = config.x_news_state?.query_hash === queryHash ? config.x_news_state : {};
  const last = Date.parse(state.last_success_at || "");
  const full = Date.parse(state.last_full_at || "");
  // max_age_hours is a provider age filter, NOT a change cursor. Recent mode is
  // opt-in: retain an overlap, expand for downtime, and periodically recheck
  // the original 7-day window for evolving older stories. Never claim lossless.
  const fullScan = config.news_freshness !== "recent" || !Number.isFinite(last) || !Number.isFinite(full) ||
    now.getTime() - full >= 7 * 86400000 || now.getTime() - last >= 7 * 86400000;
  const hours = fullScan ? 168 : Math.min(168, Math.max(48, Math.ceil((now.getTime() - last) / 3600000) + 6));
  return { hours, state: { query_hash: queryHash, last_success_at: now.toISOString(), last_full_at: fullScan ? now.toISOString() : state.last_full_at } };
}
