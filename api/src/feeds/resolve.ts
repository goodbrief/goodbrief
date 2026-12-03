/**
 * Shared feed lookup for sync paths. Loads the feed row plus the sync-state
 * join (sync_last_success_at) that the rss adapter's throttle reads.
 *
 * Auth semantics preserved from the pre-split routes: a cron caller without a
 * user context may sync any feed (the dispatcher iterates all users' feeds);
 * a user-authenticated caller only resolves their own feeds.
 */

import { queryOne } from "../lib/db.js";
import type { FeedRow } from "./types.js";

export async function resolveFeedForSync(
  feedId: string,
  userId: string | null,
  isCron: boolean,
): Promise<FeedRow | null> {
  if (isCron && !userId) {
    return await queryOne(
      `SELECT f.*, s.last_success_at AS sync_last_success_at
       FROM feeds f
       LEFT JOIN feed_sync_status s ON s.feed_id = f.id
       WHERE f.id = $1`,
      [feedId],
    );
  }
  return await queryOne(
    `SELECT f.*, s.last_success_at AS sync_last_success_at
     FROM feeds f
     LEFT JOIN feed_sync_status s ON s.feed_id = f.id
     WHERE f.id = $1 AND f.user_id = $2`,
    [feedId, userId],
  );
}
