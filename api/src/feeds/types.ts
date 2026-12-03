/**
 * Contracts for the per-source feed adapters (Phase 2 of the 2026-06
 * maintainability refactor — feeds.ts monolith split).
 *
 * Design rule that makes the starvation-loop bug class unrepresentable:
 * adapters NEVER call markFeedSyncSuccess/markFeedSyncFailure themselves.
 * They return a SyncResult; recordSyncOutcome() in status.ts is the single
 * place that maps results to sync-state stamps, and a "skipped" result
 * never stamps anything.
 */

export type SyncResult =
  | {
      status: "success";
      fetched: number;
      inserted: number;
      /** Extra fields merged into the route's JSON response (e.g. youtube's
       *  summarized count). Keys must not collide with success/fetched/inserted. */
      extra?: Record<string, unknown>;
    }
  | { status: "skipped"; reason?: string }
  | {
      status: "error";
      message: string;
      /** Original typed error retained server-side for credential-aware alert
       * routing. Route responses never serialize this field. */
      credentialError?: unknown;
      /** HTTP status the route wrapper should return. Defaults to 502 (the
       *  pre-split behavior for fetch failures so /sync-all counts them).
       *  A publisher 429/503 stays 502 here: the browser retries every 429
       *  as an edge rate-limit that never reached the handler. */
      httpStatus?: number;
      /** Publisher status, recorded in error logs. Distinct from httpStatus. */
      upstreamStatus?: number;
    };

/** Status written to error_logs. Prefer the publisher code when the route
 * itself still returns 502 so client retries stay unchanged. */
export function loggedSyncStatus(result: { httpStatus?: number; upstreamStatus?: number }): number {
  const upstream = result.upstreamStatus;
  if (Number.isInteger(upstream) && upstream! >= 400 && upstream! <= 599) return upstream!;
  return Number.isInteger(result.httpStatus) && result.httpStatus! >= 400 && result.httpStatus! <= 599
    ? result.httpStatus!
    : 502;
}

export interface FeedConfig extends Record<string, unknown> {
  json_schema?: object;
  extraction_prompt?: string;
  event_slug?: string;
  username?: string;
  x_username?: string;
  x_user_id?: string;
  news_query?: string;
  x_last_success_at?: string;
  x_polling?: { frequency?: string; hours?: number[] };
  x_news_state?: { query_hash?: string; last_full_at?: string; last_success_at?: string };
  news_freshness?: string;
  max_results?: number;
  news_posts_per_story?: number;
}

/** Feed row as loaded by resolveFeedForSync — feeds.* plus the sync-state
 *  join. Adapter-specific columns are narrowed by their consumers. */
export interface FeedRow {
  id: string;
  user_id: string;
  title: string;
  url: string;
  feed_type: string;
  feed_subtype: string | null;
  extraction_config: FeedConfig | null;
  /** From feed_sync_status via LEFT JOIN; null when never synced. */
  sync_last_success_at: string | Date | null;
  /** Dispatcher-only fields used for automatic failed-feed backoff. */
  sync_last_attempt_at?: string | Date | null;
  sync_last_error_at?: string | Date | null;
  sync_consecutive_errors?: number | null;
  [key: string]: unknown;
}

export interface SyncContext {
  /** True when the call came from cron (dispatcher or CRON_SECRET bearer). */
  isCron: boolean;
  /** Explicit/manual refresh. Bypasses adapter throttles and lets configured
   *  gallery feeds repair bounded batches of existing incomplete records. */
  force?: boolean;
}
