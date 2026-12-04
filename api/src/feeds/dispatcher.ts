/**
 * The /sync-all cron dispatcher, extracted from routes/feeds.ts and converted
 * from HTTP self-calls (localhost + CRON_SECRET round-trips) to in-process
 * adapter calls.
 *
 * Responsibilities:
 *  - load every feed (with sync-state join — the rss adapter's throttle
 *    reads sync_last_success_at)
 *  - order crawlers first, batch 3 at a time with a 3s inter-batch delay and
 *    never burst two RSS requests to the same upstream host in one batch
 *  - gate all sources on cfg.paused; apply per-source schedules afterwards
 *  - route each feed to its adapter by feed_type/feed_subtype
 *  - record outcomes via recordSyncOutcome (skip-vs-success semantics are
 *    structural: skipped results never stamp sync state)
 *  - refresh the per-user weather cache (same pass as before the split)
 */

import { query, queryRows } from "../lib/db.js";
import { logError } from "../lib/errorLogger.js";
import { shouldRunSince } from "./schedule.js";
import {
  buildHostAwareBatches,
  buildHostRetryStates,
  httpHostKey,
  shouldBackoffDegradedHost,
} from "./hostScheduling.js";
import { recordSyncOutcome } from "./status.js";
import { loggedSyncStatus, type FeedRow } from "./types.js";
import { resolveFeedAdapter } from "./registry.js";

const BATCH_SIZE = 3;
const BATCH_DELAY_MS = 3000;

export interface SyncAllResults {
  total: number;
  synced: number;
  errors: number;
  skipped: number;
}

export async function syncAllFeeds(): Promise<SyncAllResults> {
  const feeds: FeedRow[] = await queryRows(
    `SELECT f.id, f.url, f.user_id, f.feed_type, f.feed_subtype, f.title, f.extraction_config,
            s.last_success_at AS sync_last_success_at,
            s.last_attempt_at AS sync_last_attempt_at,
            s.last_error_at AS sync_last_error_at,
            s.consecutive_errors AS sync_consecutive_errors
     FROM feeds f
     LEFT JOIN feed_sync_status s ON s.feed_id = f.id`,
  );

  console.log(`Cron: syncing ${feeds.length} feeds`);
  const results: SyncAllResults = { total: feeds.length, synced: 0, errors: 0, skipped: 0 };

  const now = new Date();
  const crawlers = feeds.filter((f) => f.feed_type === "crawler");
  const others = feeds.filter((f) => f.feed_type !== "crawler");
  const batches = [
    ...buildHostAwareBatches(crawlers, BATCH_SIZE),
    ...buildHostAwareBatches(others, BATCH_SIZE),
  ];
  const rssHostStates = buildHostRetryStates(
    feeds.filter((feed) => feed.feed_type === "rss" && httpHostKey(feed.url)),
  );

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
    if (batchIndex > 0) {
      await new Promise((resolve) => setTimeout(resolve, BATCH_DELAY_MS));
    }
    const batch = batches[batchIndex];

    await Promise.all(
      batch.map(async (feed) => {
        try {
          const cfg = (feed.extraction_config) || {};
          const adapter = resolveFeedAdapter(feed);
          if (cfg.paused === true) { results.skipped++; return; }
          if (!adapter) return; // Skip unsupported non-HTTP rows (uncounted, pre-split behavior)

          // Broken RSS endpoints used to be hit every hour forever (several
          // stale feeds had >2,000 identical 403/404 failures). Preserve three
          // fast recovery attempts, then exponentially reduce automatic load.
          // Feed Manager's Retry action resets the counter for an immediate
          // operator-requested attempt.
          // The adapter registry applies the shared bounded health policy for
          // every source type. Do not layer the old endless RSS retry on it.

          // An intermittent success resets consecutive_errors, but does not
          // erase last_error_at. Temporarily slow the entire upstream host to
          // one pass every two hours after any recent failure. This is most
          // useful for shared RSS origins such as Google News and prevents a
          // success/failure oscillation from creating hourly log noise.
          if (feed.feed_type === "rss") {
            const host = httpHostKey(feed.url);
            if (host && shouldBackoffDegradedHost(rssHostStates.get(host), now)) {
              results.skipped++;
              return;
            }
          }

          if (feed.feed_type === "crawler") {
            if (!shouldRunSince(cfg, now, feed.sync_last_success_at)) { results.skipped++; return; }
          } else if (feed.feed_type === "polymarket") {
            if (cfg.paused) { results.skipped++; return; }
            if (!shouldRunSince(cfg, now, feed.sync_last_success_at)) { results.skipped++; return; }
          } else if (adapter.id === "rss") {
            // Optional schedule gating for RSS feeds (e.g. NetCarShow pinned
            // to daily 06:00 in the install zone). Only applies when cfg.frequency is set —
            // plain RSS feeds keep running every tick, throttled by
            // min_hours_between_syncs inside the adapter. NOTE: pair a daily
            // hour pin with min_hours_between_syncs ≤ ~20h, otherwise cron
            // jitter around the 24h boundary makes the throttle skip every
            // other day.
            if (cfg.paused) { results.skipped++; return; }
            if (cfg.frequency && !shouldRunSince(cfg, now, feed.sync_last_success_at)) { results.skipped++; return; }
          }

          const result = await adapter.sync(feed, { isCron: true });
          await recordSyncOutcome(feed.id, result);

          if (result.status === "success") {
            results.synced++;
          } else if (result.status === "skipped") {
            results.skipped++;
          } else {
            results.errors++;
            const status = loggedSyncStatus(result);
            await logError({
              source: "cron",
              functionName: "sync-all-feeds",
              userId: feed.user_id,
              level: "warn",
              message: `Feed ${feed.id} sync returned ${status}`,
              details: {
                feed_id: feed.id,
                feed_type: feed.feed_type,
                status,
                body: result.message.slice(0, 400),
              },
              error: result.credentialError,
            });
          }
        } catch (err) {
          console.error(`Failed to sync feed ${feed.id}:`, err);
          results.errors++;
          const msg = err instanceof Error ? err.message : String(err);
          await recordSyncOutcome(feed.id, { status: "error", message: msg });
          await logError({
            source: "cron",
            functionName: "sync-all-feeds",
            userId: feed.user_id,
            message: `Failed to sync feed ${feed.id}: ${msg}`,
            details: { feed_id: feed.id, feed_type: feed.feed_type },
            error: err,
          });
        }
      }),
    );
  }

  console.log(
    `Cron sync done: ${results.synced}/${results.total} ok, ${results.errors} errors, ${results.skipped} skipped`,
  );

  // Top-stories cluster pass — deliberately AFTER every source type has
  // synced (scheduling contract: "sequentially following the hourly feed
  // refreshes when the last source type is done") so the ranking sees the
  // freshest 24h window. Best-effort per user; never fails the sync.
  try {
    const { clusterTopStories, usersWithTopStories } = await import("../lib/storyClusters.js");
    for (const uid of await usersWithTopStories()) {
      const r = await clusterTopStories(uid);
      console.log(`story-clusters ${uid}: ${r.status}${r.clusters ? ` (${r.clusters} clusters/${r.articles} articles)` : r.reason ? ` (${r.reason})` : ""}`);
    }
  } catch (err) {
    console.error("story-clusters pass failed:", err);
  }

  // Update weather cache for all users with weather locations
  try {
    const { fetchWidgetWeatherCache } = await import("../lib/weather-stocks.js");
    const usersWithWeather = await queryRows(
      `SELECT user_id, preferences->'weather'->'locations' AS locations
       FROM profiles
       WHERE preferences->'weather'->'locations' IS NOT NULL
         AND jsonb_array_length(preferences->'weather'->'locations') > 0`,
    );
    let weatherUpdated = 0;
    for (const row of usersWithWeather) {
      try {
        const locations = row.locations || [];
        if (locations.length === 0) continue;
        const cache = await fetchWidgetWeatherCache(locations);
        if (cache.length > 0) {
          await query(
            `UPDATE profiles
             SET preferences = jsonb_set(preferences, '{weather,cache}', $1::jsonb)
             WHERE user_id = $2`,
            [JSON.stringify(cache), row.user_id],
          );
          weatherUpdated++;
        }
      } catch (e) {
        console.error(`Weather cache update failed for user ${row.user_id}:`, e);
      }
    }
    if (weatherUpdated > 0) console.log(`Weather cache updated for ${weatherUpdated} users`);
  } catch (e) {
    console.error("Weather cache sync failed:", e);
  }

  return results;
}
