// Per-feed sync status tracking, stored in the dedicated feed_sync_status
// table (one row per feed, FK ON DELETE CASCADE):
//   last_success_at      timestamptz — last fetch that produced data (or proved source healthy)
//   last_attempt_at      timestamptz — last fetch attempt, regardless of outcome
//   last_error_at        timestamptz — most recent failure timestamp
//   last_error_msg       text        — short user-facing summary of the last failure (≤200 chars)
//   consecutive_errors   int         — count since the last success; reset on success
//
// History: these fields lived inside feeds.extraction_config JSONB until
// 2026-06-12. That smeared mutable state into a user-config blob and caused a
// string of bugs (starvation loop, stale keys, client-side key stripping).
// State now has its own table; extraction_config is config-only.
//
// Consumed by the sidebar `!` badge and the FeedSyncBadge in every manager
// modal via the sync_status object returned by GET /api/feeds.

import { query } from "./db.js";

const TRUNCATE_MSG = 200;

export async function markFeedSyncSuccess(feedId: string): Promise<void> {
  try {
    await query(
      `INSERT INTO feed_sync_status (feed_id, last_success_at, last_attempt_at, consecutive_errors, last_error_msg, updated_at)
       VALUES ($1, $2, $2, 0, NULL, now())
       ON CONFLICT (feed_id) DO UPDATE SET
         last_success_at = EXCLUDED.last_success_at,
         last_attempt_at = EXCLUDED.last_attempt_at,
         consecutive_errors = 0,
         last_error_msg = NULL,
         updated_at = now()`,
      [feedId, new Date().toISOString()],
    );
  } catch (e) {
    console.error("markFeedSyncSuccess failed", feedId, e);
  }
}

export async function markFeedSyncFailure(feedId: string, errMsg: string): Promise<void> {
  try {
    const safeMsg = (errMsg || "Unknown error").slice(0, TRUNCATE_MSG);
    const nowIso = new Date().toISOString();
    await query(
      `INSERT INTO feed_sync_status (feed_id, last_attempt_at, last_error_at, last_error_msg, consecutive_errors, updated_at)
       VALUES ($1, $2, $2, $3, 1, now())
       ON CONFLICT (feed_id) DO UPDATE SET
         last_attempt_at = EXCLUDED.last_attempt_at,
         last_error_at = EXCLUDED.last_error_at,
         last_error_msg = EXCLUDED.last_error_msg,
         consecutive_errors = feed_sync_status.consecutive_errors + 1,
         updated_at = now()`,
      [feedId, nowIso, safeMsg],
    );
  } catch (e) {
    console.error("markFeedSyncFailure failed", feedId, e);
  }
}
