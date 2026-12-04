import { isSourceStopped } from "../following.js";
/**
 * Polymarket sync adapter. Body moved verbatim from
 * feedsRoutes.post("/polymarket-fetch") in routes/feeds.ts: Gamma API event
 * snapshot via fetchEventBySlug/summarizeEvent, crawler_data_points INSERT,
 * emission decision via polymarketShouldEmit, article INSERT with rendered
 * card. Auth/body parsing and the feed SELECT now happen upstream
 * (resolveFeedForSync); sync-state stamping happens in the route wrapper
 * (recordSyncOutcome).
 */

import { query, queryOne } from "../../lib/db.js";
import { logError } from "../../lib/errorLogger.js";
import {
  fetchEventBySlug,
  summarizeEvent,
  renderEventCard,
  shouldEmitArticle as polymarketShouldEmit,
  type EventSnapshot,
} from "../../lib/polymarket.js";
import type { FeedRow, SyncContext, SyncResult } from "../types.js";

// ─── Polymarket: per-feed fetch + snapshot + article emission ──────────────
// Called by sync-all on the user's chosen cadence (default daily 08:00 in the install zone)
// and once at creation time. Always inserts a snapshot row in crawler_data_points
// (same table the crawler UI reads from, so CrawlerDataView works unchanged).
// Always emits one article so the user has something to show/hide in /All;
// the title surfaces the dominant signal (resolution > biggest sub-market move >
// daily check-in).

export async function syncPolymarket(feed: FeedRow, ctx: SyncContext): Promise<SyncResult> {
  if (ctx.isCron && isSourceStopped(feed)) return { status: "skipped", reason: "Source stopped; history retained" };
  try {
    if (feed.feed_type !== "polymarket") {
      return { status: "error", message: "Not a polymarket feed", httpStatus: 400 };
    }

    const cfg = (feed.extraction_config) || {};
    const slug: string = cfg.event_slug || feed.url?.split("/event/")?.[1]?.split(/[?#]/)?.[0] || "";
    if (!slug) return { status: "error", message: "Feed has no event_slug", httpStatus: 400 };

    const event = await fetchEventBySlug(slug);
    if (!event) {
      await logError({
        source: "cron",
        functionName: "polymarket-fetch",
        userId: feed.user_id,
        level: "warn",
        message: `Polymarket event no longer returned for slug ${slug} (feed ${feed.id})`,
      });
      return { status: "error", message: "Event not found upstream", httpStatus: 404 };
    }

    const snap: EventSnapshot = summarizeEvent(event);

    // Insert the snapshot — same shape/table the crawler chart UI uses.
    const snapshotRes = await queryOne(
      `INSERT INTO crawler_data_points (feed_id, user_id, extracted_at, data, schema_snapshot)
       VALUES ($1, $2, NOW(), $3, $4) RETURNING id, extracted_at`,
      [
        feed.id,
        feed.user_id,
        JSON.stringify(snap),
        JSON.stringify({ source: "polymarket", event_id: event.id }),
      ],
    );

    // Compare with the previous snapshot (just before this one) to surface deltas.
    const prevRow = await queryOne(
      `SELECT data FROM crawler_data_points
       WHERE feed_id = $1 AND id != $2
       ORDER BY extracted_at DESC LIMIT 1`,
      [feed.id, snapshotRes.id],
    );
    const prev: EventSnapshot | null = prevRow?.data ? (prevRow.data as EventSnapshot) : null;

    // Decide whether this check-in is worth an article. Suppresses no-news days
    // (snapshot is still saved above so the chart keeps progressing). Triggers:
    //   discovery   — first ever snapshot for this feed
    //   resolution  — event just closed
    //   move        — any sub-market Yes% moved ≥ MOVE_EMIT_THRESHOLD since last
    const emission = polymarketShouldEmit(snap, prev);
    if (!emission) {
      return {
        status: "success",
        fetched: 1,
        inserted: 0,
        extra: {
          snapshot_id: snapshotRes.id,
          article_inserted: false,
          reason: "no-significant-change",
          markets: snap.markets.length,
          event_closed: snap.event_closed,
        },
      };
    }

    const html = renderEventCard(snap, prev);
    const excerpt = prev
      ? `Yes ${snap.markets.map((m) => m.yes_price != null ? `${Math.round(m.yes_price * 100)}%` : "—").join(" / ")} — 24h vol $${Math.round(snap.event_volume_24hr).toLocaleString("en-US")}`
      : `${snap.markets.length} market${snap.markets.length === 1 ? "" : "s"} — total vol $${Math.round(snap.event_volume_total).toLocaleString("en-US")}`;

    // URL includes the snapshot id so the unique (user_id, url) index doesn't collide
    // across check-ins. Clicking the article still lands on the Polymarket event page —
    // browsers ignore unknown query params.
    const articleUrl = `https://polymarket.com/event/${event.slug}?t=${snapshotRes.id}`;
    await query(
      `INSERT INTO articles
         (user_id, feed_id, title, content, excerpt, url, image_url, published_at, content_source)
       VALUES
         ($1, $2, $3, $4, $5, $6, $7, NOW(), 'polymarket')`,
      [
        feed.user_id,
        feed.id,
        emission.title,
        html,
        excerpt,
        articleUrl,
        snap.event_image,
      ],
    );

    return {
      status: "success",
      fetched: 1,
      inserted: 1,
      extra: {
        snapshot_id: snapshotRes.id,
        article_inserted: true,
        trigger: emission.trigger,
        title: emission.title,
        delta_pts: emission.delta_pts ?? null,
        markets: snap.markets.length,
        event_closed: snap.event_closed,
      },
    };
  } catch (err: unknown) {
    console.error("polymarket-fetch error:", err);
    await logError("polymarket-fetch", err);
    return { status: "error", message: (err as Error).message || "Unknown error", httpStatus: 500 };
  }
}
