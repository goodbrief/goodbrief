import { storageBuckets } from "../lib/storageBuckets.js";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { agentNewsUrl } from "../lib/agentNews.js";
import { randomUUID } from 'node:crypto';
import { independentFeedPolicySql, validateFeedRecapPolicy } from "../lib/feedRecapPolicy.js";
import { isLocalSourcePolicyPatch,validExpectedInterval } from "../feeds/following.js";
import { Hono } from "hono";
import { automaticWorkAllowed } from "../lib/sourceHealth.js";
import { feedSearchLimit } from "../middleware/requestLimits.js";
import { cleanupArticleAttachments } from "../lib/articleAttachmentStorage.js";
import { requireAuth, requireCron } from "../middleware/auth.js";
import { query, queryOne, queryRows } from "../lib/db.js";
import { logError } from "../lib/errorLogger.js";
import { stripHtml, stripCdata, parseRSSorAtom } from "../lib/xml.js";
import { isYcLaunchesUrl, parseYcLaunchesJson, YC_LAUNCHES_URL } from "../lib/ycLaunches.js";
import { isSrfBilderFeedUrl, SRF_BILDER_SUBTYPE, withSrfBilderConfig } from "../lib/srfBilder.js";
import { hydrationPolicyConfig, resolveFeedHydrationPolicy } from "../lib/feedHydrationPolicy.js";
import { resolveUserBrightDataCredential } from "../lib/brightdata.js";
import { resolveUserFirecrawlKey } from "../lib/firecrawl.js";
import { newsletterFor, crawlerUsesFirecrawl as configUsesFirecrawl } from "../adapters/registry.js";
import { resolvePublicationAdapter, validatePublicationFeedConfig } from "../lib/publicationSources.js";
import { XKeyRequiredError, resolveUserXBearerToken } from "../lib/xCredentials.js";
import { safeFetch, SsrfError } from "../lib/ssrf.js";
import { parsePolymarketUrl, fetchEventBySlug, summarizeEvent } from "../lib/polymarket.js";
import { resolveFeedForSync } from "../feeds/resolve.js";
import { recordSyncOutcome } from "../feeds/status.js";
import { syncAllFeeds } from "../feeds/dispatcher.js";
import { listFeedAdapters } from "../feeds/registry.js";
import { syncRss } from "../feeds/adapters/rss.js";
import { syncYoutube } from "../feeds/adapters/youtube.js";
import { normalizeYouTubeUrl } from "../lib/youtubeSource.js";
import { syncPodcast } from "../feeds/adapters/podcast.js";
import { syncPublication } from "../feeds/adapters/publication.js";
import { syncXAccount, syncXNews } from "../feeds/adapters/x.js";
import { DEFAULT_X_NEWS_POLLING, validateXConfig } from "../lib/xPolicy.js";
import { readXUsage, xFetch } from "../lib/xUsage.js";
import { syncPolymarket } from "../feeds/adapters/polymarket.js";
import { syncCrawler } from "../feeds/adapters/crawler.js";
import type { FeedRow, SyncContext, SyncResult } from "../feeds/types.js";

export const feedsRoutes = new Hono();

/** Safe runtime catalog. The UI uses this instead of maintaining a second
 * list of feed adapters that can drift from executable routing. */
feedsRoutes.get("/adapters", requireAuth, async (c) => c.json({ adapters: listFeedAdapters() }));

feedsRoutes.get("/x/usage", requireAuth, async c => {
  const days = Number(c.req.query("days") || 30);
  if (![7, 30, 90].includes(days)) return c.json({ error: "Choose 7, 30 or 90 days" }, 400);
  const feedId = c.req.query("feed_id");
  if (feedId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(feedId)) return c.json({ error: "Invalid source ID" }, 400);
  return c.json(await readXUsage(c.get("userId"), days, feedId));
});

// ─── List feeds (typed replacement for the /api/db proxy read) ──────────────
//
// Returns every feed for the authenticated user with sync state joined from
// feed_sync_status as a nested `sync_status` object (null until first sync).
// Optional exact-match query params: url, feed_type.

feedsRoutes.get("/", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const url = c.req.query("url");
    const feedType = c.req.query("feed_type");

    const conds: string[] = ["f.user_id = $1"];
    const params: unknown[] = [userId];
    if (url) {
      params.push(url);
      conds.push(`f.url = $${params.length}`);
    }
    if (feedType) {
      params.push(feedType);
      conds.push(`f.feed_type = $${params.length}`);
    }

    const rows = await queryRows(
      `SELECT f.*,
              CASE WHEN s.feed_id IS NULL THEN NULL ELSE json_build_object(
                'last_success_at',    s.last_success_at,
                'last_attempt_at',    s.last_attempt_at,
                'last_error_at',      s.last_error_at,
                'last_error_msg',     s.last_error_msg,
                'consecutive_errors', s.consecutive_errors,
                'health_state',h.state,'health_reason',h.reason,'next_retry_at',h.next_retry_at
              ) END AS sync_status
       FROM feeds f
       LEFT JOIN feed_sync_status s ON s.feed_id = f.id
       LEFT JOIN source_health_work h ON h.user_id=f.user_id AND h.work_key='sync:'||f.id
       WHERE ${conds.join(" AND ")}
       ORDER BY f.title`,
      params,
    );
    return c.json(rows);
  } catch (err: unknown) {
    console.error("GET /feeds error:", err);
    return c.json({ error: (err as Error)?.message || "Failed to list feeds" }, 500);
  }
});

// Clear error state on a feed (FeedManager "retry" button). Leaves
// last_success_at/last_attempt_at intact — only the error fields reset.
feedsRoutes.post("/:id/reset-sync-status", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const feedId = c.req.param("id");
    await query(
      `UPDATE feed_sync_status s
       SET consecutive_errors = 0, last_error_at = NULL, last_error_msg = NULL, updated_at = now()
       FROM feeds f
       WHERE s.feed_id = f.id AND f.id = $1 AND f.user_id = $2`,
      [feedId, userId],
    );
    return c.json({ ok: true });
  } catch (err: unknown) {
    console.error("reset-sync-status error:", err);
    return c.json({ error: (err as Error)?.message || "Failed to reset sync status" }, 500);
  }
});

// ─── Search feeds (public) ──────────────────────────────────────────────────

interface FeedResult {
  title: string;
  url: string;
  description: string;
  siteUrl: string;
  siteName: string;
  favicon: string | null;
  subscribers?: number;
  language?: string;
}

function extractSiteName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

feedsRoutes.post("/search", requireAuth, feedSearchLimit, async (c) => {
  try {
    const { query: q } = await c.req.json();
    if (typeof q !== "string" || q.length > 500) return c.json({ error: "Enter a search up to 500 characters." }, 400);
    if (q.trim().length < 2) return c.json({ results: {}, raw: [] });

    const feedlyUrl = `https://cloud.feedly.com/v3/search/feeds?query=${encodeURIComponent(q)}&count=20`;
    const response = await safeFetch(feedlyUrl, {
      headers: { "User-Agent": "BetterRSS/1.0" },
    });
    if (!response.ok) throw new Error(`Search API returned ${response.status}`);

    const data = (await response.json());
    const results: FeedResult[] = [];

    for (const item of data.results || []) {
      const feedUrl =
        item.feedId?.replace(/^feed\//, "") ||
        item.id?.replace(/^feed\//, "");
      if (!feedUrl || !feedUrl.startsWith("http")) continue;

      const siteName = item.website
        ? extractSiteName(item.website)
        : extractSiteName(feedUrl);

      results.push({
        title: item.title || siteName,
        url: feedUrl,
        description: item.description || item.coverUrl || "",
        siteUrl: item.website || "",
        siteName,
        favicon: item.iconUrl || item.visualUrl || null,
        subscribers: item.subscribers,
        language: item.language,
      });
    }

    const grouped: Record<string, FeedResult[]> = {};
    for (const feed of results) {
      if (!grouped[feed.siteName]) grouped[feed.siteName] = [];
      grouped[feed.siteName].push(feed);
    }

    return c.json({ results: grouped, raw: results });
  } catch (err) {
    console.error("Search error:", err);
    return c.json({
      error: "An unexpected error occurred.",
      results: {},
      raw: [],
    });
  }
});

// ─── Preview feed (public) ──────────────────────────────────────────────────

feedsRoutes.post("/preview", requireAuth, async (c) => {
  try {
    const { url } = await c.req.json();
    if (!url)
      return c.json({ error: "URL required" }, 400);

    let feedResponse: Response;
    try {
      feedResponse = await safeFetch(url, {
        headers: { "User-Agent": "BetterRSS/1.0" },
        timeoutMs: 10_000,
        maxBytes: 5 * 1024 * 1024,
      });
    } catch (e: unknown) {
      if (e instanceof SsrfError) return c.json({ error: (e as Error).message }, 400);
      return c.json({ error: (e as Error).message || "Fetch failed" }, 502);
    }

    if (!feedResponse.ok)
      return c.json({ error: `Feed returned ${feedResponse.status}` }, 502);

    const xml = await feedResponse.text();
    if (isYcLaunchesUrl(url)) {
      const launches = parseYcLaunchesJson(xml);
      if (launches.length === 0) return c.json({ error: "YC Launches returned no valid launch records" }, 502);
      return c.json({
        title: "Y Combinator Launches",
        description: "New products and companies launched by Y Combinator founders.",
        siteUrl: YC_LAUNCHES_URL,
        items: launches.slice(0, 5).map((launch) => ({
          title: launch.title,
          excerpt: launch.excerpt,
          published_at: launch.published_at,
          image_url: launch.image_url,
        })),
      });
    }
    const feedTitle = stripCdata(
      xml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "",
    );
    const feedDescription = stripCdata(
      xml.match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] || "",
    );
    const feedLink =
      xml.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ||
      stripCdata(
        xml.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] || "",
      );

    const parsedArticles = parseRSSorAtom(xml);
    if (parsedArticles.length === 0) {
      return c.json({ error: "No RSS or Atom entries found at this URL" }, 422);
    }
    const items = parsedArticles.slice(0, 5).map((article) => ({
      title: article.title,
      excerpt: article.excerpt.length > 160 ? `${article.excerpt.slice(0, 160)}…` : article.excerpt,
      published_at: article.published_at,
      image_url: article.image_url,
    }));
    const hydrationPolicy = resolveFeedHydrationPolicy({
      feedUrl: url,
      articles: parsedArticles,
    });

    return c.json({
      title: stripHtml(feedTitle),
      description: stripHtml(feedDescription).slice(0, 200),
      siteUrl: feedLink,
      items,
      hydrationPolicy,
    });
  } catch (err) {
    console.error("preview-feed error:", err);
    return c.json({ error: "An unexpected error occurred." });
  }
});

// ─── Sync route wrappers ─────────────────────────────────────────────────────
//
// Handler bodies live in api/src/feeds/adapters/* (Phase 2 of the
// maintainability refactor — feeds.ts monolith split). These wrappers
// preserve the pre-split HTTP contract: auth semantics, request bodies,
// response JSON shapes and status codes. Outcome stamping is
// recordSyncOutcome's job — skipped results never stamp (the starvation-loop
// guard, see api/src/feeds/status.ts).

type AdapterFn = (feed: FeedRow, ctx: SyncContext) => Promise<SyncResult>;

function syncResultResponse(c: Context, result: SyncResult) {
  if (result.status === "success") {
    return c.json({ success: true, fetched: result.fetched, inserted: result.inserted, ...(result.extra || {}) });
  }
  if (result.status === "skipped") {
    return c.json({ success: true, fetched: 0, inserted: 0, skipped: true, ...(result.reason ? { reason: result.reason } : {}) });
  }
  const status = result.httpStatus || 502;
  // Pre-split, 500-class responses returned a deliberately generic body while
  // the sync stamp carried the real error text. Keep that: result.message is
  // for feed_sync_status (via recordSyncOutcome), not for client eyes on 500.
  const message = status === 500 ? "An unexpected error occurred." : result.message;
  return c.json({ success: false, fetched: 0, inserted: 0, error: message }, status as ContentfulStatusCode);
}

function adapterRoute(adapter: AdapterFn, routeName: string) {
  return async (c: Context) => {
    try {
      const userId = c.get("userId");
      const isCron = !!c.get("isCron");
      const body = await c.req.json().catch(() => ({}));
      const cron = isCron || !!body.cron;
      // Cron without a user context may sync any feed (dispatcher semantics);
      // a user-authed caller resolves only their own feeds — null feed → 404,
      // exactly like the pre-split per-route lookups.
      const feed = await resolveFeedForSync(body.feed_id, cron && !userId ? null : userId, cron);
      if (!feed) return c.json({ error: "Feed not found" }, 404);
      if(cron && !await automaticWorkAllowed(feed.user_id,`sync:${feed.id}`))return syncResultResponse(c,{status:'skipped',reason:'Automatic work suspended or waiting for recovery. Open Source Health.'});
      const result = await adapter(feed, { isCron: cron, force: !!body.force });
      await recordSyncOutcome(feed.id, result);
      return syncResultResponse(c, result);
    } catch (err: unknown) {
      console.error(`${routeName} error:`, err);
      await logError(routeName, err);
      return c.json({ error: "An unexpected error occurred." }, 500);
    }
  };
}

feedsRoutes.post("/fetch", requireAuth, adapterRoute(syncRss, "fetch-feed"));
feedsRoutes.post("/polymarket-fetch", requireAuth, adapterRoute(syncPolymarket, "polymarket-fetch"));
feedsRoutes.post("/crawl", requireAuth, adapterRoute(syncCrawler, "crawl-feed"));
feedsRoutes.post("/x/fetch", requireAuth, adapterRoute(syncXAccount, "fetch-x-feed"));
feedsRoutes.post("/x/news", requireAuth, adapterRoute(syncXNews, "fetch-x-news"));
feedsRoutes.post("/youtube", requireAuth, adapterRoute(syncYoutube, "fetch-youtube"));
feedsRoutes.post("/podcast", requireAuth, adapterRoute(syncPodcast, "fetch-podcast"));
feedsRoutes.post("/publication", requireAuth, adapterRoute(syncPublication, "fetch-publication"));

// ─── Sync all feeds (cron) ──────────────────────────────────────────────────
// In-process dispatcher (api/src/feeds/dispatcher.ts) — no more localhost
// HTTP self-calls with CRON_SECRET.

feedsRoutes.post("/sync-all", requireCron, async (c) => {
  try {
    await cleanupArticleAttachments();
    const results = await syncAllFeeds();
    const { processNextRun } = await import("../adapterEngine/worker.js");
    // The regular cron pass advances queued mail and retryable work even without a dedicated consumer.
    for (let i = 0; i < 4; i++) {
      try {
        if (!(await processNextRun()).processed) break;
      } catch {
        await logError({ source: "cron", functionName: "adapter-ingestion", message: "Adapter queue processing failed" });
        results.errors++;
        break;
      }
    }
    return c.json(results);
  } catch (err: unknown) {
    console.error("Cron sync error:", err);
    await logError({
      source: "cron",
      functionName: "sync-all-feeds",
      message: `Cron sync fatal: ${(err as Error)?.message || String(err)}`,
      details: { stack: (err as Error)?.stack || null },
    });
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});


// ─── Backfill article images + bodies for a Bright Data feed ──────────────
// One-shot. Walks every article in the feed published since `since=YYYY-MM-DD`,
// fetches its source URL via BD, rebuilds content (gallery + body) and
// rewrites image_url + content_source='web' on the row. Idempotent because
// the image cache short-circuits on existing GCS objects. Cron-auth gated.

// Operator crawl trigger (cron-auth): force-run one crawler outside its
// schedule — used to test fetch-path changes (e.g. fetch_via:"brightdata")
// without waiting for the weekly/monthly window.
feedsRoutes.post("/crawl-cron", requireCron, async (c) => {
  try {
    const { feed_id } = await c.req.json();
    if (!feed_id) return c.json({ error: "feed_id required" }, 400);
    const feed = await queryOne<FeedRow>(`SELECT * FROM feeds WHERE id = $1`, [feed_id]);
    if (!feed) return c.json({ error: "Feed not found" }, 404);
    const { syncCrawler } = await import("../feeds/adapters/crawler.js");
    const { recordSyncOutcome } = await import("../feeds/status.js");
    const result = await syncCrawler(feed, { isCron: true, force: true });
    await recordSyncOutcome(feed.id, result);
    return c.json(result);
  } catch (err: unknown) {
    console.error("crawl-cron error:", err);
    return c.json({ error: (err as Error).message || "Unknown error" }, 500);
  }
});

feedsRoutes.post("/backfill-images", requireCron, async (c) => {
  try {
    const body = await c.req.json();
    const { feed_id, since, limit } = body;
    if (!feed_id) return c.json({ error: "feed_id required" }, 400);
    if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
      return c.json({ error: "since=YYYY-MM-DD required" }, 400);
    }
    const feed = await queryOne(`SELECT id, user_id, extraction_config FROM feeds WHERE id = $1`, [feed_id]);
    if (!feed) return c.json({ error: "Feed not found" }, 404);

    const cfg = (feed.extraction_config) || {};
    if (cfg.fetch_via !== "brightdata") {
      return c.json({ error: "Feed is not on fetch_via=brightdata — refusing to spend BD credits" }, 400);
    }
    const highlightsCount = Number(cfg.highlights_count) || 5;
    const cap = Math.min(Math.max(Number(limit) || 200, 1), 1000);

    const articles = await queryRows(
      `SELECT id, url FROM articles
       WHERE feed_id = $1 AND published_at >= $2::timestamptz
       ORDER BY published_at DESC LIMIT $3`,
      [feed_id, `${since}T00:00:00Z`, cap],
    );

    const contentSelector = typeof cfg.content_selector === "string" ? cfg.content_selector : null;
    const gallerySelector = typeof cfg.gallery_selector === "string" ? cfg.gallery_selector : null;
    const { fetchAndCacheArticleImages } = await import("../lib/articleImages.js");
    const { resolveUserBrightDataCredential } = await import("../lib/brightdata.js");
    const brightDataCredential = await resolveUserBrightDataCredential(feed.user_id);
    const stats = { total: articles.length, updated: 0, skipped: 0, failed: 0 };
    // Sequential — Bright Data per-zone concurrency is conservative on starter
    // tiers, and we don't want to lock the table or burn credits in parallel
    // failure modes.
    for (const row of articles) {
      try {
        const { contentHtml, thumbnailUrl, hasFullBody } = await fetchAndCacheArticleImages(row.url, highlightsCount, { contentSelector, gallerySelector, brightDataCredential });
        if (!contentHtml) {
          stats.skipped++;
          continue;
        }
        await query(
          `UPDATE articles
              SET content = $1,
                  image_url = COALESCE($2, image_url),
                  content_source = CASE WHEN $3::bool THEN 'web' ELSE content_source END
            WHERE id = $4`,
          [contentHtml, thumbnailUrl, hasFullBody, row.id],
        );
        stats.updated++;
      } catch (e: unknown) {
        console.warn(`backfill failed for ${row.url}: ${(e as Error)?.message || e}`);
        stats.failed++;
      }
    }

    return c.json({ success: true, since, ...stats });
  } catch (err: unknown) {
    console.error("backfill-images error:", err);
    await logError("backfill-images", err);
    return c.json({ error: (err as Error).message || "Unknown error" }, 500);
  }
});

// ─── Polymarket: preview a URL/slug (proxies Gamma so CSP stays clean) ─────

feedsRoutes.get("/polymarket-preview", requireAuth, async (c) => {
  try {
    const slugQ = c.req.query("slug");
    const urlQ = c.req.query("url");
    const raw = (slugQ || urlQ || "").toString().trim();
    if (!raw) return c.json({ error: "slug or url required" }, 400);
    const parsed = parsePolymarketUrl(raw);
    if (!parsed) return c.json({ error: "Not a recognizable Polymarket event URL or slug" }, 400);
    if (parsed.type === "market") {
      return c.json({ error: "Paste the event URL (containing /event/), not /market/" }, 400);
    }
    const event = await fetchEventBySlug(parsed.slug);
    if (!event) return c.json({ error: "Event not found in Polymarket Gamma API" }, 404);
    const snap = summarizeEvent(event);
    return c.json({
      id: snap.event_id,
      slug: snap.event_slug,
      title: snap.event_title,
      image: snap.event_image,
      end_date: snap.event_end_date,
      markets: snap.markets,
    });
  } catch (err: unknown) {
    console.error("polymarket-preview error:", err);
    return c.json({ error: (err as Error).message || "Unknown error" }, 500);
  }
});

// ─── Polymarket: add a new event feed ───────────────────────────────────────
// User pastes a polymarket.com event URL; we fetch the event from Gamma, store
// it as a `feed_type='polymarket'` feed with an extraction_config that drives
// the per-feed sync schedule (default daily 08:00 in the install zone), then run an
// immediate fetch so the first snapshot + article land right away.

feedsRoutes.post("/add-polymarket", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const url: string = (body.url || "").toString();
    const scheduleCfg = (body.schedule && typeof body.schedule === "object") ? body.schedule : null;
    const excludeFromAll: boolean = body.exclude_from_all === true;

    const parsed = parsePolymarketUrl(url);
    if (!parsed) return c.json({ error: "Not a recognizable Polymarket event URL or slug" }, 400);
    if (parsed.type === "market") {
      return c.json({ error: "Paste the event URL (containing /event/), not /market/" }, 400);
    }

    const event = await fetchEventBySlug(parsed.slug);
    if (!event) return c.json({ error: "Event not found in Polymarket Gamma API" }, 404);

    // Default schedule = daily 08:00 in the install zone. User can edit later via the existing
    // crawler edit dialog (we reuse the same extraction_config shape).
    const cfg = {
      event_id: event.id,
      event_slug: event.slug,
      image: event.image || event.icon || null,
      end_date: event.endDate || null,
      // SchedulePicker shape — identical to crawler so the existing UI re-uses cleanly.
      frequency: (scheduleCfg?.frequency as string) || "daily",
      hour: typeof scheduleCfg?.hour === "number" ? scheduleCfg.hour : 8,
      day_of_week: typeof scheduleCfg?.day_of_week === "number" ? scheduleCfg.day_of_week : 1,
      every_x_days: typeof scheduleCfg?.every_x_days === "number" ? scheduleCfg.every_x_days : 3,
      reference_date: typeof scheduleCfg?.reference_date === "string" ? scheduleCfg.reference_date : new Date().toISOString().slice(0, 10),
      paused: false as boolean,
    };

    const canonicalUrl = `https://polymarket.com/event/${event.slug}`;
    // Polymarket feeds are filtered by feed_type in a dedicated "Predictions"
    // sidebar section, so feeds.category never surfaces anywhere for them.
    // Insert with category = NULL so no stale value sits on the row.
    const inserted = await queryOne(
      `INSERT INTO feeds (user_id, title, url, category, icon, feed_type, extraction_config, exclude_from_all)
       VALUES ($1, $2, $3, NULL, $4, 'polymarket', $5, $6)
       ON CONFLICT (user_id, url) DO UPDATE SET
         title = EXCLUDED.title,
         category = NULL,
         extraction_config = EXCLUDED.extraction_config,
         exclude_from_all = EXCLUDED.exclude_from_all
       RETURNING id`,
      [
        userId,
        event.title,
        canonicalUrl,
        "📊",
        JSON.stringify(cfg),
        excludeFromAll,
      ],
    );

    // Immediate first fetch so the user sees a snapshot + article right away.
    // Fire-and-forget, in-process (was an HTTP self-call with CRON_SECRET
    // before the adapter split).
    void (async () => {
      try {
        const feed = await resolveFeedForSync(inserted.id, userId, false);
        if (!feed) return;
        const result = await syncPolymarket(feed, { isCron: false });
        await recordSyncOutcome(feed.id, result);
      } catch (e) {
        console.error("Initial polymarket fetch failed:", e);
      }
    })();

    return c.json({
      feed_id: inserted.id,
      event: {
        id: event.id,
        slug: event.slug,
        title: event.title,
        image: event.image || event.icon || null,
        end_date: event.endDate || null,
        markets: summarizeEvent(event).markets,
      },
    });
  } catch (err: unknown) {
    console.error("add-polymarket error:", err);
    await logError("add-polymarket", err);
    return c.json({ error: (err as Error).message || "Unknown error" }, 500);
  }
});

// ─── Backfill X user IDs (cron) ─────────────────────────────────────────────

feedsRoutes.post("/x/backfill", requireCron, async (c) => {
  try {
    const X_API_BASE = "https://api.x.com/2";

    // Fetch all X feeds missing x_user_id
    const feeds = await queryRows<FeedRow>(
      `SELECT id, url, user_id, extraction_config FROM feeds
       WHERE feed_type = 'x' AND feed_subtype IS DISTINCT FROM 'news'`
    );

    const toBackfill = feeds.filter((f) => {
      const cfg = f.extraction_config || {};
      return !cfg.x_user_id;
    });

    if (!toBackfill.length) {
      return c.json({ message: "All X feeds already have cached user IDs", updated: 0 });
    }

    const BATCH_SIZE = 100;
    const usernameToId: Record<string, { id: string; name: string }> = {};
    let apiCallsUsed = 0;
    let missingKeyFeeds = 0;
    let failedUsers = 0;
    let failedFeeds = 0;
    const skippedFeedIds = new Set<string>();
    const feedsByUser = new Map<string, FeedRow[]>();
    for (const feed of toBackfill) {
      const group = feedsByUser.get(feed.user_id) || [];
      group.push(feed);
      feedsByUser.set(feed.user_id, group);
    }

    for (const [userId, userFeeds] of feedsByUser) {
      let bearer: string;
      try {
        bearer = await resolveUserXBearerToken(userId);
      } catch {
        missingKeyFeeds += userFeeds.length;
        userFeeds.forEach((feed) => skippedFeedIds.add(feed.id));
        continue;
      }
      const usernames = [...new Set(userFeeds.map((f) =>
        f.url.replace("x://", "").replace("@", "").toLowerCase()
      ))];
      let userFailed = false;
      for (let i = 0; i < usernames.length; i += BATCH_SIZE) {
        const batch = usernames.slice(i, i + BATCH_SIZE);
        const res = await xFetch(
          `${X_API_BASE}/users/by?usernames=${batch.join(",")}&user.fields=name,username`,
          bearer, { userId, operation: "user_lookup" },
        );
        apiCallsUsed++;

        if (!res.ok) {
          console.error(`X user-ID backfill failed for one user's key [${res.status}]`);
          await res.text().catch(() => "");
          userFailed = true;
          break;
        }
        const data = await res.json();
        for (const u of (data.data || [])) {
          usernameToId[`${userId}:${u.username.toLowerCase()}`] = { id: u.id, name: u.name };
        }
      }
      if (userFailed) {
        failedUsers++;
        failedFeeds += userFeeds.length;
        userFeeds.forEach((feed) => skippedFeedIds.add(feed.id));
      }
    }

    let updated = 0;
    let notFound = 0;
    for (const feed of toBackfill) {
      if (skippedFeedIds.has(feed.id)) continue;
      const username = feed.url.replace("x://", "").replace("@", "").toLowerCase();
      const resolved = usernameToId[`${feed.user_id}:${username}`];
      if (!resolved) { notFound++; continue; }

      const existingConfig = feed.extraction_config || {};
      await query(
        `UPDATE feeds SET extraction_config = $1 WHERE id = $2`,
        [JSON.stringify({ ...existingConfig, x_user_id: resolved.id }), feed.id]
      );
      updated++;
    }

    return c.json({ updated, notFound, missingKeyFeeds, failedUsers, failedFeeds, apiCallsUsed, totalFeeds: toBackfill.length });
  } catch (err: unknown) {
    console.error("backfill-x-user-ids error:", err);
    return c.json({ error: (err as Error).message || "Unknown error" }, 500);
  }
});

// Refresh weather cache for the authenticated user
feedsRoutes.post("/refresh-weather", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const row = await queryOne(
      `SELECT preferences->'weather'->'locations' AS locations FROM profiles WHERE user_id = $1`,
      [userId]
    );
    const locations = row?.locations || [];
    if (locations.length === 0) return c.json({ updated: false });

    const { fetchWidgetWeatherCache } = await import("../lib/weather-stocks.js");
    const cache = await fetchWidgetWeatherCache(locations);
    if (cache.length > 0) {
      await query(
        `UPDATE profiles SET preferences = jsonb_set(preferences, '{weather,cache}', $1::jsonb) WHERE user_id = $2`,
        [JSON.stringify(cache), userId]
      );
    }
    return c.json({ updated: true, locations: cache.length });
  } catch (err: unknown) {
    console.error("Weather cache refresh failed:", err);
    return c.json({ error: "Failed to refresh weather cache" }, 500);
  }
});

// ─── Typed feed CRUD (replaces the /api/db generic proxy for `feeds`) ────────
//
// Registered AFTER the named routes above on purpose: Hono resolves matches in
// registration order, so the existing named POST routes (/search, /preview,
// /fetch, /add-polymarket, …) and GET /polymarket-preview always win over the
// parameterized routes below. The param routes here are method-disjoint anyway
// (the file has no other PATCH/DELETE handlers, no other two-segment GET, and
// no other POST on "/" or "/import"), so nothing can shadow or be shadowed.
//
// Security model (carried over from the audited api/src/routes/db.ts proxy):
// - user_id always comes from the auth context, never from the body.
// - Writes go through explicit column allowlists; unknown body keys are
//   silently ignored. user_id/id/created_at are never writable.
// - crawler_data_points is scoped via ownership join on the parent feed.

// JSONB-safe parameter encoding — same convention as the db.ts proxy.
function toPgValue(val: unknown): unknown {
  return typeof val === "object" && val !== null ? JSON.stringify(val) : val;
}

// Insert allowlist. Covers every shim insert call site (addFeed, addTickerFeed,
// addNewsletterFeed, notesApi getOrCreateNotesFeed, AddXAccount, AddXNewsSearch,
// AddYouTubeChannel, AddCrawlerDialog, BookmarkImporter, QuickAddUrl).
const FEED_INSERT_COLUMNS = [
  "title", "url", "category", "icon", "feed_type", "feed_subtype",
  "exclude_from_all", "include_in_recaps",
  "recap_signal_only", "recap_prompt", "recap_priority", "recap_placement", "extraction_config",
] as const;

// Update allowlist. `url` is included beyond the base spec because two live
// call sites update it (XManager x-news query rename rewrites url +
// extraction_config; AddCrawlerDialog edit mode updates url). extraction_config
// itself is NOT directly writable — only mergeable via extraction_config_patch.
const FEED_UPDATE_COLUMNS = [
  "title", "url", "category", "icon", "exclude_from_all", "include_in_recaps",
  "recap_signal_only", "recap_prompt", "recap_priority", "recap_placement",
] as const;

const FEED_RECAP_PROMPT_MAX_LENGTH = 4000;

function validateAndNormalizeRecapPrompt(body: Record<string, unknown>): string | null {
  const policyError = validateFeedRecapPolicy(body);
  if (policyError) return policyError;
  if (body.recap_prompt === undefined) return null;
  if (body.recap_prompt !== null && typeof body.recap_prompt !== "string") {
    return "recap_prompt must be a string or null";
  }
  if (typeof body.recap_prompt === "string") {
    const normalized = body.recap_prompt.trim();
    if (normalized.length > FEED_RECAP_PROMPT_MAX_LENGTH) {
      return `recap_prompt must be at most ${FEED_RECAP_PROMPT_MAX_LENGTH} characters`;
    }
    body.recap_prompt = normalized || null;
  }
  return null;
}

function configUsesBrightData(config: Record<string, unknown>): boolean {
  return config.fetch_via === "brightdata"
    || (config.fetch_article_images === true && config.image_fetch_via !== "direct");
}

// Create a feed. Body keys outside FEED_INSERT_COLUMNS are ignored; absent
// columns fall back to their DB defaults (category 'Uncategorized', icon '📡',
// feed_type 'rss'). Returns the inserted row. A duplicate (user_id, url)
// surfaces as a 500 with the unique-violation message — same visible behavior
// as the old shim insert path.
feedsRoutes.post("/", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    if (body?.feed_type === "agent_news") body.url = agentNewsUrl();
    let newsletterAddress: string | undefined;
    if (body?.feed_type === "newsletter") {
      const profile = await queryOne("SELECT preferences FROM profiles WHERE user_id = $1", [userId]);
      const cfg = profile?.preferences?.newsletter_config;
      const domain=cfg?.inbound_email_domain&&cfg?.resend_api_key?cfg.inbound_email_domain:
        process.env.INBOUND_EMAIL_DOMAIN||process.env.DEFAULT_NEWSLETTER_DOMAIN||'mail.goodbrief.co';
      const slug = randomUUID();
      newsletterAddress = `newsletter-${slug}@${domain.toLowerCase()}`;
      if (!body.url) {
        body.url = `newsletter://${slug}`;
        body.icon = newsletterFor(body.feed_subtype)?.icon ?? "📧";
        body.exclude_from_all = !!body.feed_subtype;
        body.include_in_recaps = !body.feed_subtype;
      }
    }
    if (typeof body?.title !== "string" || !body.title.trim() ||
        typeof body?.url !== "string" || !body.url.trim()) {
      return c.json({ error: "title and url are required" }, 400);
    }
    if (isYcLaunchesUrl(body.url)) {
      body.feed_type = "rss";
      body.feed_subtype = "yc_launches";
    }
    if (body.feed_subtype === SRF_BILDER_SUBTYPE) {
      if (!isSrfBilderFeedUrl(body.url)) {
        return c.json({ error: "The SRF Bilder der Woche preset requires the supported SRF feed URL" }, 400);
      }
      body.feed_type = "rss";
      body.extraction_config = withSrfBilderConfig(body.extraction_config);
      if (body.exclude_from_all === undefined) body.exclude_from_all = true;
      if (body.include_in_recaps === undefined) body.include_in_recaps = true;
    }
    const effectiveFeedType = body.feed_type ?? "rss";
    if (effectiveFeedType === "youtube") {
      try {
        const original = body.url;
        body.url = normalizeYouTubeUrl(original);
        if (body.title === original) body.title = body.url.slice("youtube://".length);
      } catch (error: unknown) { return c.json({ error: (error as Error).message }, 400); }
    }
    const suppliedConfig = body.extraction_config && typeof body.extraction_config === "object"
      ? body.extraction_config
      : {};
    if (effectiveFeedType === "x") {
      const error = validateXConfig(suppliedConfig);
      if (error) return c.json({ error }, 400);
      body.extraction_config = { ...(body.feed_subtype === "news" ? { x_polling: DEFAULT_X_NEWS_POLLING } : {}), ...suppliedConfig };
    }
    if (effectiveFeedType === "rss" && body.feed_subtype !== "yc_launches" && suppliedConfig.hydrate_content === undefined) {
      const urlPolicy = resolveFeedHydrationPolicy({ feedUrl: body.url });
      if (!urlPolicy.hydrateContent) {
        body.extraction_config = { ...suppliedConfig, ...hydrationPolicyConfig(urlPolicy) };
      }
    }
    if (effectiveFeedType === "publication") {
      try {
        const adapter = resolvePublicationAdapter(body.url, suppliedConfig.publication_adapter);
        if (!adapter.discoverable) return c.json({ error: "Manual publication collections are created through PDF upload" }, 400);
        body.extraction_config = { ...suppliedConfig, publication_adapter: adapter.id };
        const configError = validatePublicationFeedConfig(body.url, body.extraction_config);
        if (configError) return c.json({ error: configError }, 400);
      } catch (err: unknown) {
        return c.json({ error: (err as Error)?.message || "Unsupported publication adapter" }, 400);
      }
    }
    if (configUsesBrightData((body.extraction_config || {}) as Record<string, unknown>)) {
      try {
        await resolveUserBrightDataCredential(userId);
      } catch (err: unknown) {
        return c.json({ error: (err as Error)?.message || "Your Bright Data key is required" }, 400);
      }
    }
    if (configUsesFirecrawl((body.extraction_config || {}) as Record<string, unknown>, effectiveFeedType, body.url || "")) {
      try {
        await resolveUserFirecrawlKey(userId, "feed-create");
      } catch (err: unknown) {
        return c.json({ error: (err as Error)?.message || "Your Firecrawl key is required" }, 400);
      }
    }
    if (effectiveFeedType === "x") {
      try {
        await resolveUserXBearerToken(userId);
      } catch (err: unknown) {
        return c.json({ error: err instanceof XKeyRequiredError ? (err as Error).message : "Your X Bearer Token is required" }, 400);
      }
    }
    const promptError = validateAndNormalizeRecapPrompt(body);
    if (promptError) return c.json({ error: promptError }, 400);

    const cols: string[] = ["user_id"];
    const values: unknown[] = [userId];
    if (effectiveFeedType === "newsletter" && newsletterAddress) {
      cols.push("newsletter_address");
      values.push(newsletterAddress);
    }
    for (const col of FEED_INSERT_COLUMNS) {
      if (body[col] === undefined) continue;
      cols.push(col);
      values.push(toPgValue(body[col]));
    }

    const placeholders = cols.map((_, i) => `$${i + 1}`);
    const row = await queryOne(
      `INSERT INTO feeds (${cols.join(", ")}) VALUES (${placeholders.join(", ")}) RETURNING *`,
      values,
    );
    return c.json(row);
  } catch (err: unknown) {
    console.error("POST /feeds error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Bulk import (OPML / importFeedsToDb). Body: { feeds: [{title,url,category,icon}] }.
// Rows missing title or url are skipped; existing (user_id, url) pairs are left
// untouched. Returns { inserted: n } = rows actually written.
feedsRoutes.post("/import", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json();
    const feeds = Array.isArray(body?.feeds) ? body.feeds : [];
    const rows = feeds.filter(
      (f) => f && typeof f.title === "string" && f.title.trim() &&
                  typeof f.url === "string" && f.url.trim(),
    );
    if (rows.length === 0) return c.json({ inserted: 0 });
    if (rows.length > 1000) return c.json({ error: "Too many feeds (max 1000 per import)" }, 400);

    const values: unknown[] = [];
    const tuples = rows.map((f) => {
      const base = values.length;
      const policy = resolveFeedHydrationPolicy({ feedUrl: f.url });
      const config = policy.hydrateContent ? {} : hydrationPolicyConfig(policy);
      values.push(userId, f.title, f.url, f.category ?? "Uncategorized", f.icon ?? "📡", JSON.stringify(config));
      return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}::jsonb)`;
    });

    const result = await query(
      `INSERT INTO feeds (user_id, title, url, category, icon, extraction_config)
       VALUES ${tuples.join(", ")}
       ON CONFLICT (user_id, url) DO NOTHING`,
      values,
    );
    return c.json({ inserted: result.rowCount ?? 0 });
  } catch (err: unknown) {
    console.error("POST /feeds/import error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Update a feed. Allowlisted scalar/JSONB columns plus the special
// extraction_config_patch key, which merges server-side so concurrent writers
// (and the old read-merge-write race in patchExtractionConfig) can't clobber
// unrelated keys. Returns the updated row; 404 if the feed isn't the caller's.
feedsRoutes.patch("/:id", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const feedId = c.req.param("id");
    const body = await c.req.json();
    if (body.url !== undefined) {
      const source = await queryOne(`SELECT feed_type FROM feeds WHERE id = $1 AND user_id = $2`, [feedId, userId]);
      if (!source) return c.json({ error: "Feed not found" }, 404);
      if (source.feed_type === "youtube") {
        try { body.url = normalizeYouTubeUrl(body.url); }
        catch (error: unknown) { return c.json({ error: (error as Error).message }, 400); }
      }
    }
    const promptError = validateAndNormalizeRecapPrompt(body);
    if (promptError) return c.json({ error: promptError }, 400);

    const sets: string[] = [];
    const values: unknown[] = [];
    for (const col of FEED_UPDATE_COLUMNS) {
      if (body[col] === undefined) continue;
      values.push(toPgValue(body[col]));
      sets.push(`${col} = $${values.length}`);
    }

    if (body.extraction_config_patch !== undefined) {
      const patch = body.extraction_config_patch;
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        return c.json({ error: "extraction_config_patch must be an object" }, 400);
      }
      if (patch.paused !== undefined && typeof patch.paused !== "boolean") return c.json({ error: "paused must be a boolean" }, 400);
      if(!validExpectedInterval(patch))return c.json({error:'expected_interval_days must be 1–730, or null for the source default'},400);
      const followingOnly = isLocalSourcePolicyPatch(patch);
      const existing = await queryOne(
        `SELECT feed_type, url, extraction_config FROM feeds WHERE id = $1 AND user_id = $2`,
        [feedId, userId],
      );
      if (!existing) return c.json({ error: "Feed not found" }, 404);
      const mergedConfig = { ...((existing.extraction_config) || {}), ...patch };
      if (existing.feed_type === "x") {
        const error = validateXConfig(mergedConfig, patch);
        if (error) return c.json({ error }, 400);
      }
      if (!followingOnly && existing.feed_type === "publication") {
        const configError = validatePublicationFeedConfig(typeof body.url === "string" ? body.url : existing.url, mergedConfig);
        if (configError) return c.json({ error: configError }, 400);
      }
      if (!followingOnly && configUsesBrightData(mergedConfig)) {
        try {
          await resolveUserBrightDataCredential(userId);
        } catch (err: unknown) {
          return c.json({ error: (err as Error)?.message || "Your Bright Data key is required" }, 400);
        }
      }
      if (!followingOnly && configUsesFirecrawl(mergedConfig, existing.feed_type || "rss", typeof body.url === "string" ? body.url : existing.url)) {
        try {
          await resolveUserFirecrawlKey(userId, "feed-update");
        } catch (err: unknown) {
          return c.json({ error: (err as Error)?.message || "Your Firecrawl key is required" }, 400);
        }
      }
      values.push(JSON.stringify(patch));
      sets.push(`extraction_config = COALESCE(extraction_config, '{}'::jsonb) || $${values.length}::jsonb`);
    }

    if (sets.length === 0) return c.json({ error: "Nothing to update" }, 400);

    const editsPolicy = body.exclude_from_all !== undefined || body.include_in_recaps !== undefined;
    values.push(feedId, userId);
    const row = await queryOne(
      `UPDATE feeds SET ${sets.join(", ")}
       WHERE id = $${values.length - 1} AND user_id = $${values.length}
       ${editsPolicy ? "AND "+independentFeedPolicySql : ""}
       RETURNING *`,
      values,
    );
    if (!row && editsPolicy && await queryOne("SELECT id FROM stories WHERE user_id=$1 AND update_feed_id=$2",[userId,feedId]))
      return c.json({error:"Edit this feed’s visibility and recap inclusion in the owning story."},409);
    if (!row) return c.json({ error: "Feed not found" }, 404);
    return c.json(row);
  } catch (err: unknown) {
    console.error("PATCH /feeds/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Delete a feed. Articles, crawler_data_points and feed_sync_status all have
// ON DELETE CASCADE on feed_id, so children clean up in the same statement
// (PolymarketManager's explicit data-point pre-delete becomes unnecessary).
feedsRoutes.delete("/:id", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const feedId = c.req.param("id");
    const publicationFiles = await queryRows<{ storage_path: string }>(
      `SELECT storage_path FROM publication_issues WHERE feed_id = $1 AND user_id = $2`,
      [feedId, userId],
    ).catch(() => []);
    if (publicationFiles.length > 0) {
      const { Storage } = await import("@google-cloud/storage");
      const storage = new Storage();
      const bucket = storage.bucket(storageBuckets.attachments());
      await Promise.all(publicationFiles.map((row) => bucket.file(row.storage_path).delete().catch(() => undefined)));
    }
    const result = await query(
      `DELETE FROM feeds WHERE id = $1 AND user_id = $2`,
      [feedId, userId],
    );
    return c.json({ ok: true, deleted: result.rowCount ?? 0 });
  } catch (err: unknown) {
    console.error("DELETE /feeds/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

// Crawler/Polymarket data points for one feed. Ownership enforced via the
// parent-feed join (the proxy's article_tags pattern applied to
// crawler_data_points). Frontend call sites use limit 50/100/180, all ASC.
feedsRoutes.get("/:id/data-points", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const feedId = c.req.param("id");
    const limitRaw = parseInt(c.req.query("limit") || "", 10);
    const limit = Math.min(Math.max(Number.isNaN(limitRaw) ? 100 : limitRaw, 1), 500);

    // Window to the MOST RECENT `limit` points, then re-sort ASC for charting.
    // A plain `ORDER BY extracted_at ASC LIMIT n` returns the OLDEST n rows, so once a
    // feed accumulates more than `limit` daily points the newest days fall off the end
    // and the grid freezes at (start + limit) days.
    const rows = await queryRows(
      `SELECT id, extracted_at, data FROM (
         SELECT d.id, d.extracted_at, d.data
         FROM crawler_data_points d
         JOIN feeds f ON f.id = d.feed_id
         WHERE d.feed_id = $1 AND f.user_id = $2
         ORDER BY d.extracted_at DESC
         LIMIT $3
       ) sub
       ORDER BY extracted_at ASC`,
      [feedId, userId, limit],
    );
    return c.json(rows);
  } catch (err: unknown) {
    console.error("GET /feeds/:id/data-points error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});
