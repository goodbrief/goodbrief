/**
 * The ONLY caller of markFeedSyncSuccess/markFeedSyncFailure in the sync
 * pipeline. Adapters return SyncResult; this maps it to sync-state stamps.
 *
 * Invariant (AGENTS.md "skip-vs-success stamping"): a skipped result stamps
 * NOTHING. The min_hours_between_syncs throttle compares against
 * last_success_at — stamping on skip pushes the window forward every cron
 * tick and starves the feed forever (the NetCarShow incident, commit 78b72c7).
 */

import { markFeedSyncSuccess, markFeedSyncFailure } from "../lib/feedStatus.js";
import type { SyncResult } from "./types.js";

export async function recordSyncOutcome(feedId: string, result: SyncResult): Promise<void> {
  if (result.status === "success") {
    await markFeedSyncSuccess(feedId);
  } else if (result.status === "error") {
    await markFeedSyncFailure(feedId, result.message);
  }
  // "skipped" → intentionally no stamp.
}
