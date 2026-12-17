import type { FeedConfig } from "../types.js";
import type { ExtractionConfig } from "../../lib/articleExtract.js";
import { isSourceStopped } from "../following.js";
/**
 * RSS/Atom adapter — body moved from the POST /fetch handler
 * (feedsRoutes.post("/fetch") in routes/feeds.ts). Auth, request-body parsing,
 * and the feed SELECT now happen upstream in resolveFeedForSync; sync-state
 * stamping happens downstream in recordSyncOutcome. Everything in between
 * (fetch_via resolution, min_hours throttle, the three fetch branches, parse,
 * dedupe, Bright Data hydration, batch insert) is preserved as-is.
 */

import { query, queryRows } from "../../lib/db.js";
import { logError } from "../../lib/errorLogger.js";
import { parseRSSorAtom, extractExcerpt } from "../../lib/xml.js";
import { safeExternalUrl } from "../../lib/html.js";
import { stripHiddenHtml } from "../../lib/emailHtml.js";
import { hydrationPolicyConfig, resolveFeedHydrationPolicy } from "../../lib/feedHydrationPolicy.js";
import { resolveUserBrightDataCredential, type BrightDataCredential } from "../../lib/brightdata.js";
import { appendVideoLinks, extractYcLaunchYoutubeUrls, isYcLaunchesUrl, parseYcLaunchesJson } from "../../lib/ycLaunches.js";
import { SRF_BILDER_SUBTYPE, withSrfBilderConfig } from "../../lib/srfBilder.js";
import { safeFetch, SsrfError } from "../../lib/ssrf.js";
import { resolveUserFirecrawlKey, scrapeFirecrawl } from "../../lib/firecrawl.js";
import type { FeedRow, SyncContext, SyncResult } from "../types.js";

async function runWithLimit<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = items.slice();
  const workers = Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) {
      const item = queue.shift();
      if (item === undefined) break;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

export async function syncRss(feed: FeedRow, ctx: SyncContext): Promise<SyncResult> {
  if (ctx.isCron && isSourceStopped(feed)) return { status: "skipped", reason: "Source stopped; history retained" };
  try {
    // Skip non-HTTP feeds
    if (
      !feed.url.startsWith("http://") &&
      !feed.url.startsWith("https://")
    ) {
      return { status: "skipped" };
    }

    // Per-feed knobs in extraction_config:
    //   fetch_via="brightdata"|"firecrawl"  — route through a residential-egress proxy so
    //                                         we bypass datacenter-IP blocks at the source
    //                                         (some hosts blanket-block AS15169/AS13335/
    //                                         AS31898). "brightdata" is the standard;
    //                                         "firecrawl" is kept for backward-compat.
    //                                         Reads bool fetch_via_firecrawl=true as legacy.
    //   min_hours_between_syncs=<int>       — soft throttle. Skip if the last success was
    //                                         < N hours ago. Defaults to 24 whenever a
    //                                         proxy fetcher is in use.
    const rawCfg = (feed.extraction_config) || {};
    const cfg: FeedConfig & ExtractionConfig = feed.feed_subtype === SRF_BILDER_SUBTYPE
      ? withSrfBilderConfig(rawCfg)
      : rawCfg;
    const fetchVia: "brightdata" | "firecrawl" | null =
      cfg.fetch_via === "brightdata" || cfg.fetch_via === "firecrawl"
        ? cfg.fetch_via
        : cfg.fetch_via_firecrawl ? "firecrawl" : null;
    const useProxy = fetchVia !== null;
    let brightDataCredential: BrightDataCredential | undefined;
    const needsBrightData = fetchVia === "brightdata"
      || (cfg.fetch_article_images === true && cfg.image_fetch_via !== "direct");
    if (needsBrightData) {
      try {
        brightDataCredential = await resolveUserBrightDataCredential(feed.user_id);
      } catch (e: unknown) {
        return { status: "error", message: (e as Error)?.message || String(e), credentialError: e, httpStatus: 400 };
      }
    }
    const minHours = Number(cfg.min_hours_between_syncs) || (useProxy ? 24 : 0);
    // Sync state lives in feed_sync_status (joined above), NOT in
    // extraction_config — reading cfg.last_success_at here would silently
    // disable the throttle now that nothing writes that key anymore.
    const lastSuccessAt: string | null = feed.sync_last_success_at
      ? new Date(feed.sync_last_success_at).toISOString()
      : null;

    if (!ctx.force && minHours > 0 && lastSuccessAt) {
      const hoursSince = (Date.now() - new Date(lastSuccessAt).getTime()) / 3_600_000;
      if (Number.isFinite(hoursSince) && hoursSince < minHours) {
        return {
          status: "skipped",
          reason: `min_hours_between_syncs=${minHours}, last success ${hoursSince.toFixed(1)}h ago`,
        };
      }
    }

    let xmlText: string;
    if (fetchVia === "brightdata") {
      try {
        const { fetchTextViaBrightData } = await import("../../lib/brightdata.js");
        xmlText = await fetchTextViaBrightData(feed.url, brightDataCredential!);
      } catch (e: unknown) {
        if (e instanceof SsrfError) return { status: "error", message: "Invalid or unsafe feed URL", httpStatus: 502 };
        return { status: "error", message: `Bright Data: ${(e as Error)?.message || e}`, httpStatus: 502 };
      }
      if (!xmlText) {
        return { status: "error", message: "Bright Data returned empty body", httpStatus: 502 };
      }
    } else if (fetchVia === "firecrawl") {
      let firecrawlKey: string;
      try {
        firecrawlKey = await resolveUserFirecrawlKey(feed.user_id, "rss-firecrawl-fetch");
      } catch (e: unknown) {
        return { status: "error", message: (e as Error)?.message || String(e), credentialError: e, httpStatus: 400 };
      }
      let scrapeRes: Response;
      try {
        scrapeRes = await scrapeFirecrawl(firecrawlKey, { url: feed.url, formats: ["rawHtml"], onlyMainContent: false });
      } catch (e: unknown) {
        if (e instanceof SsrfError) return { status: "error", message: "Invalid or unsafe feed URL", httpStatus: 502 };
        return { status: "error", message: "Firecrawl could not be reached", httpStatus: 502 };
      }
      if (!scrapeRes.ok) {
        const msg = `Firecrawl HTTP ${scrapeRes.status}`;
        return { status: "error", message: msg, httpStatus: 502 };
      }
      const fcJson = (await scrapeRes.json());
      if (fcJson?.success === false) return { status: "error", message: "Firecrawl reported an unsuccessful scrape", httpStatus: 502 };
      xmlText = fcJson?.data?.rawHtml || "";
      if (!xmlText) {
        return { status: "error", message: "Firecrawl returned empty rawHtml", httpStatus: 502 };
      }
    } else {
      let feedResponse: Response;
      try {
        feedResponse = await safeFetch(feed.url, {
          headers: { "User-Agent": "Readwise RSS Reader/1.0" },
          timeoutMs: 15_000,
          maxBytes: 10 * 1024 * 1024,
        });
      } catch (fetchErr: unknown) {
        const isSsrf = fetchErr instanceof SsrfError;
        const msg = isSsrf ? "Invalid or unsafe feed URL" : (fetchErr as Error).message;
        // Return 502 (not 200) so the /sync-all dispatcher's resp.ok check correctly
        // marks failure rather than overwriting our failure mark with success.
        return { status: "error", message: msg, httpStatus: 502 };
      }

      if (!feedResponse.ok) {
        const upstreamStatus = feedResponse.status;
        return {
          status: "error",
          message: `Feed returned ${upstreamStatus}`,
          httpStatus: 502,
          ...(Number.isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus <= 599 ? { upstreamStatus } : {}),
        };
      }
      xmlText = await feedResponse.text();
    }

    const isYcLaunches = feed.feed_subtype === "yc_launches" || isYcLaunchesUrl(feed.url);
    const parsedArticles = isYcLaunches ? parseYcLaunchesJson(xmlText) : parseRSSorAtom(xmlText);
    if (isYcLaunches && parsedArticles.length === 0) {
      return {
        status: "error",
        message: "YC Launches returned no valid launch records",
        httpStatus: 502,
      };
    }

    // Per-feed URL filter (regex, falls back to substring on an invalid pattern).
    // Lets a broad feed (e.g. SRF "Das Neueste") be narrowed to a single series
    // (url_include="bilder-der-woche") so we never ingest or hydrate the rest.
    const urlInclude = typeof cfg.url_include === "string" && cfg.url_include.trim() ? cfg.url_include.trim() : null;
    const urlExclude = typeof cfg.url_exclude === "string" && cfg.url_exclude.trim() ? cfg.url_exclude.trim() : null;
    const matchesUrlFilter = (url: string): boolean => {
      const test = (pat: string) => {
        try { return new RegExp(pat, "i").test(url); } catch { return url.includes(pat); }
      };
      if (urlInclude && !test(urlInclude)) return false;
      if (urlExclude && test(urlExclude)) return false;
      return true;
    };

    // Deduplicate by validated http(s) URL (and apply the URL filter).
    // Internal schemes (e.g. newsletter://, note://) are never accepted from feed items.
    const seenUrls = new Set<string>();
    const dedupedArticles = parsedArticles.filter((a) => {
      const safeUrl = safeExternalUrl(a.url);
      if (!safeUrl || seenUrls.has(safeUrl)) return false;
      a.url = safeUrl;
      if (!matchesUrlFilter(a.url)) return false;
      seenUrls.add(a.url);
      return true;
    });

    const hydrationPolicy = resolveFeedHydrationPolicy({
      feedUrl: feed.url,
      articles: dedupedArticles,
      explicitHydrateContent: cfg.hydrate_content,
    });
    const wantsContentHydration = hydrationPolicy.hydrateContent;

    // Existing feeds predate setup-time analysis. Persist an automatic opt-out
    // once when the live feed proves that page fetching is either incompatible
    // or redundant. Feed Manager then reflects the adapter's effective policy.
    if (cfg.hydrate_content === undefined && !wantsContentHydration) {
      await query(
        `UPDATE feeds
         SET extraction_config = COALESCE(extraction_config, '{}'::jsonb) || $1::jsonb
         WHERE id = $2
           AND NOT (COALESCE(extraction_config, '{}'::jsonb) ? 'hydrate_content')`,
        [JSON.stringify(hydrationPolicyConfig(hydrationPolicy)), feed.id],
      );
    }

    // If this feed is on Bright Data, the source's images are on the same
    // blocked host as the XML. Two modes:
    //
    // - fetch_article_images=true: fetch each article's URL via BD, pick the
    //   top-N curated images from that page, rehost all of them, and prepend a
    //   gallery to article.content so ImageLightbox's existing carousel just
    //   works. Costs ~6 BD credits/article (1 page + 5 images).
    //
    // - Otherwise: just rehost the single thumbnail the RSS gave us.
    //
    // Failures are non-fatal — fall back to whatever the RSS produced.
    // Track which articles got the full-page treatment so we can mark
    // content_source='web' on insert (signals to ArticleView that there's no
    // need to fetch + no need for an AI summary fallback).
    const fullBodyArticleUrls = new Set<string>();
    const newHydrationUrlSet = new Set<string>();
    const retryHydrationUrlSet = new Set<string>();
    // Hydration runs for Bright Data feeds (rehost the blocked thumbnail) AND
    // for any feed with fetch_article_images set — including direct-fetch feeds
    // (image_fetch_via="direct") that need no proxy at all (SRF / Rokka).
    const wantsHydration = cfg.fetch_article_images === true;
    // Automatic direct hydration: at sync, fetch each NEW ordinary article's
    // page and store readable full text. `hydrate_content=false` is the explicit
    // opt-out. No LLM or paid proxy is involved; failed extraction keeps the RSS
    // body and the reader may retry direct extraction on open.
    //
    // hydrate_content=true used to be the opt-in form of this behavior. Existing
    // true values remain compatible; absence now means the product default (on).
    //
    // At sync, direct-fetch each NEW article's page and
    // store the extracted readable body as content (content_source='web') —
    // for open sites whose RSS only carries teasers (e.g. deutsche-startups.de).
    // Same extraction + usability gate as the on-open /articles/fetch-content
    // route; when a page fails the gate the RSS teaser stays and the on-open
    // flow may retry direct extraction. AI summary generation remains an
    // explicit user action. Text-only:
    // no image galleries, no Bright Data, no LLM at sync.
    const imageFetchVia: "brightdata" | "direct" = cfg.image_fetch_via === "direct" ? "direct" : "brightdata";
    if ((fetchVia === "brightdata" || wantsHydration || wantsContentHydration || isYcLaunches) && dedupedArticles.length > 0) {
      // Dedup against the DB before doing any heavy per-article work — the RSS
      // feed returns the same 50 items every sync, but only 0-2 are typically
      // new. Running fetchAndCacheArticleImages on the 48 already-in-DB rows
      // was hitting Bright Data's concurrency cap and timing out the whole
      // route (the eventual INSERT ON CONFLICT DO NOTHING would have dedupe'd,
      // but only after the heavy work was already done).
      const urlList = dedupedArticles.map((a) => a.url).filter(Boolean);
      const existingRows = urlList.length
        ? await queryRows(
            `SELECT url, content_source, content FROM articles WHERE user_id = $1 AND url = ANY($2::text[])`,
            [feed.user_id, urlList],
          )
        : [];
      const existingByUrl = new Map<string, string>(
        existingRows.map((r): [string, string] => [String(r.url), String(r.content_source || "feed")]),
      );
      // Hydrate every newly discovered item, including the complete initial
      // back-catalog returned by a feed. Capping first sync left the remaining
      // rows permanently teaser-only because subsequent syncs correctly saw
      // them as existing and skipped heavy work.
      const newArticles = dedupedArticles.filter((a) => !existingByUrl.has(a.url));
      // A transient page-fetch failure must not become permanent merely because
      // the RSS URL now deduplicates. New failures are stored as `feed_retry`;
      // legacy `feed` teasers predate that marker. Repair at most 8 existing
      // rows per pass, then mark a second failure `feed_unavailable` so blocked
      // and paywalled publishers are not hammered hourly forever.
      const retryArticles = wantsContentHydration
        ? [
            ...dedupedArticles.filter((a) => existingByUrl.get(a.url) === "feed_retry"),
            ...dedupedArticles.filter((a) => existingByUrl.get(a.url) === "feed"),
          ].slice(0, 8)
        : [];
      // A manual refresh of an explicitly configured gallery feed is also a
      // repair operation. Revisit existing rows that contain at most one
      // image so adapter improvements (or a transient upstream miss) can
      // restore the gallery without direct database intervention. Automatic
      // syncs never incur this extra proxy/image work, and the same bounded
      // batch size as ordinary hydration retries prevents a large feed from
      // monopolizing a worker.
      const contentByUrl = new Map<string, string>(
        existingRows.map((r): [string, string] => [String(r.url), String(r.content || "")]),
      );
      const forceGalleryRepairArticles = ctx.force && typeof cfg.gallery_selector === "string" && cfg.gallery_selector.trim()
        ? dedupedArticles.filter((a) => {
            const source = existingByUrl.get(a.url);
            if (source !== "web" && source !== "feed_unavailable") return false;
            return (contentByUrl.get(a.url)?.match(/<img\b/gi) || []).length <= 1;
          }).slice(0, 8)
        : [];
      for (const article of retryArticles) retryHydrationUrlSet.add(article.url);
      for (const article of newArticles) newHydrationUrlSet.add(article.url);
      const articlesNeedingHydration = [...newArticles, ...retryArticles, ...forceGalleryRepairArticles];
      const fetchArticleImages = !!cfg.fetch_article_images;
      const highlightsCount = Number(cfg.highlights_count) || 5;
      const contentSelector = typeof cfg.content_selector === "string" ? cfg.content_selector : null;
      const gallerySelector = typeof cfg.gallery_selector === "string" ? cfg.gallery_selector : null;
      const rokkaPattern = typeof cfg.image_providers?.rokka?.pattern === "string" ? cfg.image_providers.rokka.pattern : null;
      const captionDescSelector = typeof cfg.caption_desc_selector === "string" ? cfg.caption_desc_selector : null;
      const captionSourceSelector = typeof cfg.caption_source_selector === "string" ? cfg.caption_source_selector : null;
      const { cacheImageViaBrightData, cacheImageViaDirectFetch } = await import("../../lib/imageCache.js");
      const { fetchAndCacheArticleImages } = await import("../../lib/articleImages.js");
      const { fetchReadableArticle } = await import("../../lib/articleExtract.js");
      const thumbCacher = imageFetchVia === "direct"
        ? cacheImageViaDirectFetch
        : (url: string) => cacheImageViaBrightData(url, brightDataCredential!);
      // Limit concurrency on the heavy article-page-fetch path. Bright Data
      // Web Unlocker tolerates a small concurrent batch fine but firing 50 at
      // once exhausts its per-zone budget and stalls the route.
      const HEAVY_CONCURRENCY = 4;
      await runWithLimit(articlesNeedingHydration, HEAVY_CONCURRENCY, async (a) => {
        if (fetchArticleImages && a.url && /^https?:\/\//.test(a.url)) {
          try {
            const { contentHtml, thumbnailUrl, hasFullBody } = await fetchAndCacheArticleImages(a.url, highlightsCount, {
              contentSelector, gallerySelector, imageFetchVia, rokkaPattern, captionDescSelector, captionSourceSelector,
              brightDataCredential,
            });
            if (contentHtml) {
              // The fetched page replaces the RSS description so the article
              // view shows the gallery + the full article text immediately —
              // no click-through to the blocked source, no AI summary needed.
              a.content = contentHtml;
              if (thumbnailUrl) {
                a.image_url = thumbnailUrl;
              } else if (a.image_url && /^https?:\/\//.test(a.image_url)) {
                // A strict gallery selector or byte-level integrity guard may
                // reject every in-page image while the page body itself is
                // still usable. Rehost the RSS thumbnail before returning so
                // blocked sources never retain a broken/decoy cover URL.
                try {
                  a.image_url = await thumbCacher(a.image_url);
                } catch (e: unknown) {
                  console.warn(`RSS thumbnail fallback failed for ${a.image_url}: ${(e as Error)?.message || e}`);
                }
              }
              if (hasFullBody) fullBodyArticleUrls.add(a.url);
              return;
            }
          } catch (e: unknown) {
            console.warn(`article-images failed for ${a.url}: ${(e as Error)?.message || e}`);
          }
        }
        // Text-only content hydration (hydrate_content): direct fetch + shared
        // readability extraction. Failure keeps the RSS teaser (non-fatal).
        if ((wantsContentHydration || isYcLaunches) && a.url && /^https?:\/\//.test(a.url)) {
          let readable;
          if (isYcLaunches) {
            try {
              const detailResponse = await safeFetch(a.url, {
                headers: { "User-Agent": "Mozilla/5.0 (compatible; GoodBriefBot/1.0)" },
                timeoutMs: 15_000,
                maxBytes: 5 * 1024 * 1024,
              });
              const detailPayload = detailResponse.ok ? await detailResponse.text() : "";
              // YC's index record is the canonical complete text. Detail URLs
              // may return either HTML or the launch record itself as JSON;
              // evaluating the latter as readability text leaked raw JSON into
              // the reader. Fetch the detail only for optional video discovery.
              readable = { extractedHtml: a.content, usable: true };
              a.content = appendVideoLinks(
                a.content,
                extractYcLaunchYoutubeUrls(detailPayload),
              );
            } catch (e: unknown) {
              console.warn(`YC launch detail hydration failed for ${a.url}: ${(e as Error)?.message || e}`);
              readable = { extractedHtml: "", usable: false };
            }
          } else {
            readable = await fetchReadableArticle(a.url, cfg);
          }
          if (readable.usable && wantsContentHydration) {
            if (!isYcLaunches) a.content = readable.extractedHtml;
            fullBodyArticleUrls.add(a.url);
            console.log(`hydrate_content ok: ${a.url} (${readable.extractedHtml.length} chars)`);
          } else if (!readable.usable) {
            console.log(`hydrate_content gate-fail (keeping RSS teaser): ${a.url} (extracted ${readable.extractedHtml.length} chars)`);
          }
        }
        // Fallback: rehost the single RSS thumbnail — only for Bright Data /
        // image-hydration feeds (the pre-hydrate_content scope). Content-only
        // feeds are open sites; their RSS thumbnails load fine unrehosted.
        if ((fetchVia === "brightdata" || wantsHydration) && a.image_url && /^https?:\/\//.test(a.image_url)) {
          try {
            a.image_url = await thumbCacher(a.image_url);
          } catch (e: unknown) {
            console.warn(`image cache failed for ${a.image_url}: ${(e as Error)?.message || e}`);
          }
        }
      });
    }

    let insertedCount = 0;
    if (dedupedArticles.length > 0) {
      // Build batch upsert query. content_source='web' on articles where we
      // pulled the full body via Bright Data — signals to ArticleView/Lightbox
      // that the cached HTML is authoritative (no need to re-fetch, no AI
      // summary fallback).
      const values: unknown[] = [];
      const placeholders: string[] = [];
      const datedUrls: string[] = [];
      let idx = 1;
      for (const a of dedupedArticles) {
        if (a.hasFeedDate) datedUrls.push(a.url);
        placeholders.push(
          `($${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++})`,
        );
        // `feed_retry` means a newly inserted direct-fetch failure gets one
        // later-sync retry. A second failure (or one bounded repair attempt for
        // a legacy `feed` row) becomes `feed_unavailable`, which still renders
        // as an ordinary feed body but is not fetched on every hourly sync.
        const contentSource = fullBodyArticleUrls.has(a.url)
          ? "web"
          : wantsContentHydration && newHydrationUrlSet.has(a.url)
            ? "feed_retry"
            : wantsContentHydration && retryHydrationUrlSet.has(a.url)
              ? "feed_unavailable"
              : "feed";
        const cleanContent = stripHiddenHtml(a.content);
        values.push(
          feed.id,
          feed.user_id,
          a.title,
          a.excerpt?.trim() ? a.excerpt : extractExcerpt(cleanContent),
          cleanContent,
          a.url,
          a.image_url,
          a.published_at,
          contentSource,
        );
      }

      // EXCLUDED.published_at includes the insert fallback even for an undated item.
      values.push(datedUrls);
      const hasFeedDate = `EXCLUDED.url = ANY($${values.length}::text[])`;
      const updateHydratedContent = `(articles.content_source IN ('feed', 'feed_retry')
                  AND EXCLUDED.content_source IN ('web', 'feed_unavailable'))
              OR (${ctx.force && wantsHydration ? "TRUE" : "FALSE"}
                  AND articles.content_source IN ('web', 'feed_unavailable')
                  AND EXCLUDED.content_source = 'web')`;
      try {
        await query(
          `INSERT INTO articles (feed_id, user_id, title, excerpt, content, url, image_url, published_at, content_source)
           VALUES ${placeholders.join(", ")}
           ON CONFLICT (user_id, url) DO UPDATE
             SET published_at = CASE WHEN ${hasFeedDate} THEN EXCLUDED.published_at ELSE articles.published_at END,
                 content = CASE WHEN ${updateHydratedContent} THEN EXCLUDED.content ELSE articles.content END,
                 excerpt = CASE WHEN (${updateHydratedContent}) AND NULLIF(btrim(articles.excerpt), '') IS NULL
                                THEN EXCLUDED.excerpt ELSE articles.excerpt END,
                 image_url = CASE WHEN ${updateHydratedContent} THEN COALESCE(EXCLUDED.image_url, articles.image_url) ELSE articles.image_url END,
                 content_source = CASE WHEN ${updateHydratedContent} THEN EXCLUDED.content_source ELSE articles.content_source END
           WHERE (${hasFeedDate} AND articles.published_at IS DISTINCT FROM EXCLUDED.published_at) OR ${updateHydratedContent}`,
          values,
        );
        insertedCount = dedupedArticles.length;
      } catch (err: unknown) {
        // Surface to BOTH telemetry surfaces:
        //   - error_logs (admin dashboard)
        //   - feeds.extraction_config sync-status fields (sidebar badge)
        // Then return 502 so the /sync-all dispatcher's resp.ok branch
        // doesn't overwrite our failure mark with success.
        console.error("Batch upsert error:", (err as Error).message);
        await logError({
          source: "api",
          functionName: "fetch-feed",
          userId: feed.user_id,
          message: `Batch upsert failed for feed ${feed.id}: ${(err as Error).message}`,
          details: { feed_id: feed.id },
        });
        return {
          status: "error",
          message: `Batch upsert failed: ${(err as Error).message?.slice(0, 160) || "unknown"}`,
          httpStatus: 502,
        };
      }
    }

    return {
      status: "success",
      fetched: parsedArticles.length,
      inserted: insertedCount,
    };
  } catch (err: unknown) {
    console.error("fetch-feed error:", err);
    return { status: "error", message: (err as Error)?.message || String(err), httpStatus: 500 };
  }
}
