import { isSourceStopped } from "../following.js";
/**
 * X (Twitter) feed adapters, extracted from routes/feeds.ts:
 * syncXAccount carries the body of POST /x/fetch (account timeline reads,
 * user-supplied bearer token only) and syncXNews the body of POST /x/news
 * (Stories search, user-supplied bearer token only). The module-level helpers
 * (X_API_BASE, expandUrls, buildMedia, pickThumb) moved with them — they were
 * used only by the X paths. Auth/body parsing, feed loading (now
 * resolveFeedForSync upstream) and sync-state stamping (now recordSyncOutcome
 * in the route wrapper) were removed; everything else is preserved verbatim.
 */

import { query, queryOne, queryRows } from "../../lib/db.js";
import { logError } from "../../lib/errorLogger.js";
import { XKeyRequiredError, resolveUserXBearerToken } from "../../lib/xCredentials.js";
import { xHandle, xPostAuthor, xPostContent } from "../../lib/xAttribution.js";
import type { FeedRow, SyncContext, SyncResult } from "../types.js";
import { validateXConfig, xNewsWindow, xSyncDue } from "../../lib/xPolicy.js";
import { xFetch, withXWork, xWorkFence, recordXNewsOutcome, type XUsageContext } from "../../lib/xUsage.js";

const X_API_BASE = "https://api.x.com/2";

const X_SPEND_CAP_MESSAGE =
  "X API spend cap reached. Increase the cap in the X developer portal, then sync again.";
const X_FORBIDDEN_MESSAGE =
  "X API access forbidden. Check the token's project access and spend cap, then sync again.";

function xApiFailure(status: number, operation: string): SyncResult {
  if (status === 402) {
    // This is an actionable outage, not a schedule/throttle skip. Returning an
    // error makes feed_sync_status surface it instead of leaving a stale green
    // success badge indefinitely.
    return { status: "error", message: X_SPEND_CAP_MESSAGE, httpStatus: 402 };
  }
  if (status === 403) {
    return { status: "error", message: X_FORBIDDEN_MESSAGE, httpStatus: 403 };
  }
  return {
    status: "error",
    message: `X API ${operation} error: ${status}`,
    httpStatus: 502,
  };
}

interface XUser { username?: string; name?: string }
interface XMedia { type: string; url?: string; preview_image_url?: string }
interface XPost {
  id: string;
  text?: string;
  author_id?: string;
  created_at?: string;
  conversation_id?: string;
  in_reply_to_user_id?: string;
  entities?: { urls?: { url: string; expanded_url?: string }[] };
  attachments?: { media_keys?: string[] };
  referenced_tweets?: { id: string; type: string }[];
}
interface XNewsStory {
  id: string;
  name?: string;
  hook?: string;
  summary?: string;
  updated_at?: string;
  cluster_posts_results?: { post_id?: string }[];
}

function expandUrls(text: string, entities: XPost["entities"], tweetId: string): string {
  let t = text;
  (entities?.urls || []).forEach((u) => {
    if (u.expanded_url?.includes(`/status/${tweetId}`)) {
      t = t.replace(u.url, "").trim();
    } else if (u.expanded_url) {
      t = t.replace(u.url, u.expanded_url);
    }
  });
  return t.trim();
}

function buildMedia(
  mediaKeys: string[],
  mediaMap: Record<string, XMedia>,
): XMedia[] {
  return mediaKeys
    .map((mk) => mediaMap[mk])
    .filter(Boolean);
}

function pickThumb(media: XMedia[]): string | null {
  for (const m of media) {
    if (m.type === "photo" && m.url) return m.url;
    if (m.preview_image_url) return m.preview_image_url;
  }
  return null;
}

/** Fetch up to `cap` posts by ID and render them as escaped post cards
 *  ("Posts behind this story"). COSTS PAID POST-READS — call only on explicit
 *  opt-in (news_posts_per_story sync config) or direct user request (the
 *  ArticleView button → POST /articles/x-story-posts). Returns null when the
 *  lookup fails (X spend cap 402/403, network); empty html when no ids. */
export async function buildXStoryPostsContent(
  postIds: string[],
  bearerToken: string,
  cap: number,
  context: XUsageContext,
): Promise<{ html: string; thumb: string | null } | null> {
  const ids = [...new Set(postIds.filter(Boolean))].slice(0, Math.min(Math.max(cap, 1), 10));
  if (ids.length === 0) return { html: "", thumb: null };
  const { escapeHtml } = await import("../../lib/html.js");

  const pparams = new URLSearchParams({
    ids: ids.join(","),
    "tweet.fields": "created_at,text,entities,attachments",
    "user.fields": "name,username",
    "media.fields": "url,preview_image_url,type",
    expansions: "author_id,attachments.media_keys",
  });
  const postsRes = await xFetch(`${X_API_BASE}/tweets?${pparams.toString()}`, bearerToken, { ...context, operation: "posts_lookup" });
  if (!postsRes.ok) {
    console.warn(`x story posts lookup failed (${postsRes.status})`);
    return null;
  }
  const postsData = (await postsRes.json());
  const userMap: Record<string, XUser> = {};
  (postsData.includes?.users || []).forEach((u) => { userMap[u.id] = u; });
  const mediaMap: Record<string, XMedia> = {};
  (postsData.includes?.media || []).forEach((m) => { mediaMap[m.media_key] = m; });
  const posts: XPost[] = postsData.data || [];
  if (posts.length === 0) return { html: "", thumb: null };

  let thumb: string | null = null;
  const cards = posts.map((t) => {
    const author = userMap[t.author_id] || {};
    const text = escapeHtml(expandUrls(t.text || "", t.entities, t.id));
    const when = t.created_at ? new Date(t.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "";
    const media = buildMedia(t.attachments?.media_keys || [], mediaMap);
    if (!thumb) thumb = pickThumb(media);
    const img = pickThumb(media);
    const handle = escapeHtml(author.username || "");
    return (
      `<blockquote style="border-left:3px solid #ccc;margin:0 0 16px;padding:8px 12px;">` +
      `<p style="margin:0 0 4px;"><strong>${escapeHtml(author.name || handle || "Unknown")}</strong>` +
      (handle ? ` <a href="https://x.com/${handle}">@${handle}</a>` : "") +
      (when ? ` · ${escapeHtml(when)}` : "") + `</p>` +
      `<p style="margin:0;">${text}</p>` +
      (img ? `<p style="margin:8px 0 0;"><img src="${escapeHtml(img)}" alt="" loading="lazy" style="max-width:100%;height:auto;border-radius:8px;"></p>` : "") +
      `<p style="margin:8px 0 0;"><a href="https://x.com/i/status/${escapeHtml(String(t.id))}">View on X</a></p>` +
      `</blockquote>`
    );
  });
  return { html: `<h3>Posts behind this story</h3>${cards.join("")}`, thumb };
}

// ─── X account timeline (was POST /x/fetch) ─────────────────────────────────

async function runXSync(feed: FeedRow, ctx: SyncContext, adapter: (feed: FeedRow, ctx: SyncContext, usage: XUsageContext) => Promise<SyncResult>): Promise<SyncResult> {
  if (ctx.isCron && isSourceStopped(feed)) return { status: "skipped", reason: "Source stopped; history retained" };
  const configError = validateXConfig(feed.extraction_config || {}, feed.extraction_config || {}, true);
  if (configError) return { status: "error", message: configError, httpStatus: 400 };
  if (ctx.isCron && !ctx.force && !xSyncDue(feed.extraction_config || {}, new Date(), feed.extraction_config?.x_last_success_at || feed.sync_last_success_at)) {
    return { status: "skipped", reason: "Not due for the saved X polling schedule. Sync now remains available." };
  }
  try {
    const result = await withXWork(feed.user_id, `feed:${feed.id}`, async lease => {
      // Re-read after claiming: another instance may have completed since the
      // dispatcher loaded its snapshot. No held pool connection during HTTP.
      const fresh = await queryOne(`SELECT extraction_config,url FROM feeds WHERE id=$1 AND user_id=$2`, [feed.id, feed.user_id]);
      if (!fresh) return { status: "skipped", reason: "Source no longer exists." } as SyncResult;
      const current = { ...feed, url: fresh.url || feed.url, extraction_config: fresh.extraction_config || {} };
      if (ctx.isCron && (isSourceStopped(current) || !ctx.force && !xSyncDue(current.extraction_config, new Date(), current.extraction_config.x_last_success_at || feed.sync_last_success_at))) {
        return { status: "skipped", reason: "Source stopped or already checked for this polling slot." } as SyncResult;
      }
      const result = await adapter(current, ctx, { userId: feed.user_id, feedId: feed.id, operation: "timeline", lease });
      if (result.status === "success") {
        await lease.renew();
        const params: unknown[] = [feed.id, feed.user_id, current.url, current.feed_subtype === "news" ? current.extraction_config.news_query : null];
        const fence = xWorkFence(lease, params);
        const stamped = await query(`UPDATE feeds SET extraction_config=coalesce(extraction_config,'{}'::jsonb)||jsonb_build_object('x_last_success_at',now())
          WHERE id=$1 AND user_id=$2 AND url=$3 AND ($4::text IS NULL OR extraction_config->>'news_query'=$4) AND ${fence}`, params);
        if (!stamped.rowCount) {
          await lease.renew();
          return { status: "skipped", reason: "Source changed during this check. Sync again to check its new settings." } as SyncResult;
        }
      }
      return result;
    });
    return result || { status: "skipped", reason: "An X sync is already running; no duplicate request was made." };
  } catch {
    await logError({ source: "api", functionName: "x-sync-coordination", userId: feed.user_id,
      message: "X sync coordination or usage storage failed; no further paid requests were made.", details: { feed_id: feed.id } });
    return { status: "error", message: "X sync could not complete. Check source status and retry later.", httpStatus: 502 };
  }
}

export function syncXAccount(feed: FeedRow, ctx: SyncContext): Promise<SyncResult> {
  return runXSync(feed, ctx, syncXAccountImpl);
}

async function syncXAccountImpl(feed: FeedRow, ctx: SyncContext, usage: XUsageContext): Promise<SyncResult> {
  if (feed.feed_type !== "x" || feed.feed_subtype === "news") return { status: "error", message: "Not an X account source", httpStatus: 400 };
  if (ctx.isCron && isSourceStopped(feed)) return { status: "skipped", reason: "Source stopped; history retained" };
  try {
    const usernameRaw = feed.url.replace("x://", "").replace("@", "");
    if (!usernameRaw) return { status: "error", message: "Invalid X feed URL", httpStatus: 400 };

    let BEARER_TOKEN: string;
    try {
      BEARER_TOKEN = await resolveUserXBearerToken(feed.user_id);
    } catch (error) {
      return {
        status: "error",
        message: error instanceof XKeyRequiredError ? error.message : "Your X Bearer Token could not be loaded.",
        credentialError: error,
        httpStatus: 400,
      };
    }

    // Resolve username → x_user_id
    const extractionConfig = (feed.extraction_config) || {};
    let xUserId: string | null = extractionConfig.x_user_id || null;

    if (!xUserId) {
      const userLookupRes = await xFetch(
        `${X_API_BASE}/users/by/username/${encodeURIComponent(usernameRaw)}?user.fields=name,username`, BEARER_TOKEN,
        { ...usage, operation: "user_lookup" },
      );
      if (!userLookupRes.ok) {
        return xApiFailure(userLookupRes.status, "user lookup");
      }
      const userLookupData = (await userLookupRes.json());
      xUserId = userLookupData?.data?.id || null;
      const displayName = userLookupData?.data?.name || usernameRaw;
      if (!xUserId)
        return {
          status: "error",
          message: `X user @${usernameRaw} not found`,
          httpStatus: 404,
        };

      // Cache x_user_id
      const updateTitle =
        feed.title === `@${usernameRaw}` || feed.title === usernameRaw;
      const cacheParams: unknown[] = updateTitle
          ? [JSON.stringify({ x_user_id: xUserId }), feed.id, displayName]
          : [JSON.stringify({ x_user_id: xUserId }), feed.id];
      cacheParams.push(feed.user_id);
      const ownerParam = cacheParams.length;
      const cacheFence = xWorkFence(usage.lease, cacheParams);
      await query(`UPDATE feeds SET extraction_config = coalesce(extraction_config,'{}'::jsonb)||$1::jsonb${updateTitle ? ", title = $3" : ""} WHERE id = $2 AND user_id=$${ownerParam} AND ${cacheFence}`, cacheParams);
    }

    // since_id
    const mostRecent = await queryOne(
      `SELECT url FROM articles WHERE feed_id = $1 ORDER BY published_at DESC LIMIT 1`,
      [feed.id],
    );
    let sinceId: string | null = null;
    if (mostRecent?.url) {
      const match = mostRecent.url.match(/\/status\/(\d+)/);
      if (match) sinceId = match[1];
    }

    // Fetch tweets
    const params = new URLSearchParams({
      max_results: "20",
      // exclude=replies drops both replies-to-others (which we'd discard
      // anyway in the loop below) and self-thread continuations server-side,
      // so X never bills us for fetching them OR their referenced_tweets.
      // Self-replies (thread continuations) are also lost — acceptable tradeoff
      // since our existing dedup already kept only one tweet per conversation.
      // Keep retweets= true (we display retweets with their referenced text).
      exclude: "replies",
      "tweet.fields":
        "author_id,created_at,text,entities,attachments,referenced_tweets,conversation_id,in_reply_to_user_id",
      "media.fields":
        "url,preview_image_url,type",
      "user.fields": "name,username",
      expansions:
        "attachments.media_keys,referenced_tweets.id,referenced_tweets.id.author_id,referenced_tweets.id.attachments.media_keys",
    });
    if (sinceId) params.set("since_id", sinceId);

    const tweetsRes = await xFetch(
      `${X_API_BASE}/users/${xUserId}/tweets?${params.toString()}`, BEARER_TOKEN, usage,
    );
    if (!tweetsRes.ok) {
      return xApiFailure(tweetsRes.status, "timeline");
    }

    const tweetsData = (await tweetsRes.json());
    const tweets: XPost[] = tweetsData.data || [];

    const mediaMap: Record<string, XMedia> = {};
    (tweetsData.includes?.media || []).forEach((m) => {
      mediaMap[m.media_key] = m;
    });
    const refTweetMap: Record<string, XPost> = {};
    (tweetsData.includes?.tweets || []).forEach((t) => {
      refTweetMap[t.id] = t;
    });
    const refUserMap: Record<string, XUser> = {};
    (tweetsData.includes?.users || []).forEach((u) => {
      refUserMap[u.id] = u;
    });

    if (tweets.length === 0) {
      return { status: "success", fetched: 0, inserted: 0 };
    }

    // Map tweets → articles (simplified — full logic from original)
    const articles = [];
    const processedThreads = new Set<string>();

    for (const tweet of tweets) {
      const tweetUrl = `https://x.com/${usernameRaw}/status/${tweet.id}`;
      const createdAt = tweet.created_at
        ? new Date(tweet.created_at).toISOString()
        : new Date().toISOString();

      const refs = tweet.referenced_tweets || [];
      const rtRef = refs.find((r) => r.type === "retweeted");
      const replyRef = refs.find((r) => r.type === "replied_to");

      // Skip replies to others
      if (
        replyRef &&
        tweet.in_reply_to_user_id &&
        tweet.in_reply_to_user_id !== xUserId
      )
        continue;

      const cid = tweet.conversation_id || tweet.id;
      const isThreadContinuation =
        replyRef && tweet.in_reply_to_user_id === xUserId;
      if (isThreadContinuation && processedThreads.has(cid)) continue;
      if (isThreadContinuation) processedThreads.add(cid);

      const myMediaKeys: string[] =
        tweet.attachments?.media_keys || [];
      const myMedia = buildMedia(myMediaKeys, mediaMap);

      let text = expandUrls(tweet.text || "", tweet.entities, tweet.id);
      if (rtRef) {
        const orig = refTweetMap[rtRef.id];
        if (orig) text = expandUrls(orig.text || "", orig.entities, orig.id);
      }

      let imageUrl: string | null = pickThumb(myMedia);
      if (!imageUrl && rtRef) {
        const orig = refTweetMap[rtRef.id];
        if (orig) {
          const origMedia = buildMedia(
            orig.attachments?.media_keys || [],
            mediaMap,
          );
          imageUrl = pickThumb(origMedia);
        }
      }

      const title =
        text.length > 100 ? text.substring(0, 100) + "…" : text || "(no text)";

      const original = rtRef ? refTweetMap[rtRef.id] : tweet;
      const quoteRef = original?.referenced_tweets?.find((r) => r.type === "quoted");
      const quoted = quoteRef ? refTweetMap[quoteRef.id] : null;
      const content = xPostContent({
        text,
        author: xPostAuthor(original, refUserMap, xUserId!, usernameRaw),
        isRepost: !!rtRef,
        reposter: rtRef ? xPostAuthor(tweet, refUserMap, xUserId!, usernameRaw) || xHandle(usernameRaw) : null,
        quoted: quoted ? {
          text: expandUrls(quoted.text || "", quoted.entities, quoted.id),
          author: xPostAuthor(quoted, refUserMap, xUserId!, usernameRaw),
          id: String(quoted.id),
        } : null,
        quoteUnavailable: !!quoteRef && !quoted,
      });

      articles.push({
        feed_id: feed.id,
        user_id: feed.user_id,
        title,
        url: tweetUrl,
        excerpt: text,
        content,
        published_at: createdAt,
        image_url: imageUrl,
        content_source: "feed",
      });
    }

    // Batch insert
    let inserted = 0;
    for (const article of articles) {
      await usage.lease.renew();
      const params: unknown[] = [article.feed_id, article.user_id, article.title, article.url, article.excerpt, article.content, article.published_at, article.image_url, article.content_source];
      const fence = xWorkFence(usage.lease, params);
      const saved = await query(
          `INSERT INTO articles (feed_id, user_id, title, url, excerpt, content, published_at, image_url, content_source)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9 WHERE ${fence}
           ON CONFLICT (user_id, url) DO NOTHING`,
          params,
        );
      await usage.lease.renew();
      inserted += saved.rowCount || 0;
    }

    return { status: "success", fetched: tweets.length, inserted };
  } catch (err: unknown) {
    console.error("fetch-x-feed error:", err);
    await logError({
      source: "api",
      functionName: "fetch-x-feed",
      message: (err as Error)?.message || String(err),
    });
    return { status: "error", message: (err as Error)?.message || String(err), httpStatus: 500 };
  }
}

// ─── X news / Stories search (was POST /x/news) ─────────────────────────────

export function syncXNews(feed: FeedRow, ctx: SyncContext): Promise<SyncResult> {
  return runXSync(feed, ctx, syncXNewsImpl);
}

async function syncXNewsImpl(feed: FeedRow, ctx: SyncContext, usage: XUsageContext): Promise<SyncResult> {
  if (ctx.isCron && isSourceStopped(feed)) return { status: "skipped", reason: "Source stopped; history retained" };
  const outcome = { new_articles: 0, updated_articles: 0, unchanged_articles: 0 };
  let context: XUsageContext | null = null;
  try {
    if (feed.feed_type !== "x" || feed.feed_subtype !== "news")
      return { status: "error", message: "Not an X news search feed", httpStatus: 400 };

    const extractionConfig = (feed.extraction_config) || {};
    const newsQuery: string = extractionConfig.news_query;
    if (!newsQuery)
      return { status: "error", message: "No news_query configured", httpStatus: 400 };

    let userBearerToken: string;
    try {
      userBearerToken = await resolveUserXBearerToken(feed.user_id);
    } catch (error) {
      return {
        status: "error",
        message: error instanceof XKeyRequiredError ? error.message : "Your X Bearer Token could not be loaded.",
        credentialError: error,
        httpStatus: 400,
      };
    }

    // news_posts_per_story > 0 opts into hydrating each NEW story with the
    // actual posts it's based on (cluster_posts_results = 10 post IDs per
    // story; docs.x.com/x-api/news). Every request uses the feed owner's token;
    // post hydration remains opt-in and capped because it consumes post reads.
    const postsPerStory = Math.min(Math.max(Number(extractionConfig.news_posts_per_story) || 0, 0), 10);

    const window = xNewsWindow(extractionConfig, new Date());
    const params = new URLSearchParams({
      query: newsQuery,
      max_results: String(extractionConfig.max_results || 10),
      max_age_hours: String(window.hours),
      "news.fields": "id,name,summary,hook,keywords,category,updated_at,cluster_posts_results",
    });

    const newsUrl = `${X_API_BASE}/news/search?${params.toString()}`;
    context = { ...usage, operation: "news_search" };
    const newsRes = await xFetch(newsUrl, userBearerToken, context);

    if (!newsRes.ok) {
      if (newsRes.status === 402 || newsRes.status === 403)
        return xApiFailure(newsRes.status, "news search");
      return {
        status: "error",
        message: `X News API error: ${newsRes.status}`,
        httpStatus: 502,
      };
    }

    const newsData = (await newsRes.json());
    if (!newsData || newsData.data !== undefined && !Array.isArray(newsData.data) ||
        !newsData.data && newsData.errors?.length) throw new Error("X News returned an unusable response; no scan progress was advanced.");
    const stories = [...new Map<string, XNewsStory>((newsData.data || []).map((story) => [String(story.id), story])).values()];

    // Sync-time post hydration is opt-in via news_posts_per_story (default OFF —
    // Posts are loaded on request via the ArticleView button, which
    // calls POST /articles/x-story-posts → buildXStoryPostsContent below).
    const storyUrlOf = (s: XNewsStory) => `https://x.com/i/news/${s.id}`;
    const existingRows = stories.length ? await queryRows(
      `SELECT id,url,title,excerpt,content,content_source FROM articles WHERE user_id=$1 AND url=ANY($2::text[])`,
      [feed.user_id, stories.map(storyUrlOf)],
    ) : [];
    const existing = new Map(existingRows.map(row => [row.url, row]));
    const { escapeHtml } = await import("../../lib/html.js");

    for (const story of stories) {
      await usage.lease?.renew();
      const storyUrl = storyUrlOf(story);
      const title = story.name || story.hook || story.summary || "(news story)";
      const excerpt = story.summary || story.hook || "";
      const validDate = Date.parse(story.updated_at || "");
      const publishedAt = Number.isFinite(validDate)
        ? new Date(validDate).toISOString()
        : new Date().toISOString();

      let content = escapeHtml(excerpt) ? `<p>${escapeHtml(excerpt)}</p>` : "";
      let imageUrl: string | null = null;
      let contentSource = "feed";
      const postIds = [...new Set<string>((story.cluster_posts_results || []).map((p) => p?.post_id ? String(p.post_id) : "").filter(Boolean))].slice(0, 10);
      const old = existing.get(storyUrl);
      if (old) {
        if (old.title === title && (old.excerpt || "") === excerpt) { outcome.unchanged_articles++; continue; }
        const updatedState = await withXWork(feed.user_id, `article:${old.id}`, async articleLease => {
          const current = await queryOne(`SELECT title,excerpt,content,content_source FROM articles WHERE id=$1 AND user_id=$2`, [old.id, feed.user_id]);
          if (!current) return "gone";
          if (current.title === title && (current.excerpt || "") === excerpt) return "unchanged";
          // Share the same article lease as interactive post loading, so an
          // evolving summary cannot overwrite newly downloaded paid post cards.
          const marker = String(current.content || "").indexOf("<h3>Posts behind this story</h3>");
          const body = marker >= 0 ? content + String(current.content).slice(marker) : current.content_source === "web" ? current.content : content;
          await articleLease.renew();
          const params: unknown[] = [title, excerpt, body, publishedAt, postIds, old.id, feed.user_id];
          const feedFence = xWorkFence(usage.lease, params);
          const articleFence = xWorkFence(articleLease, params);
          await query(`UPDATE articles SET title=$1,excerpt=$2,content=$3,published_at=$4,x_news_post_ids=$5,ai_summary=NULL
            WHERE id=$6 AND user_id=$7 AND ${feedFence} AND ${articleFence}`, params);
          await usage.lease.renew();
          await articleLease.renew();
          return "updated";
        });
        if (updatedState === null) throw new Error("A story is being updated; the next bounded retry will recheck it.");
        if (updatedState === "updated") outcome.updated_articles++; else outcome.unchanged_articles++;
        continue;
      }
      if (postsPerStory > 0 && userBearerToken) {
        const built = await buildXStoryPostsContent(postIds, userBearerToken, postsPerStory, context);
        if (built?.html) {
          content += built.html;
          imageUrl = built.thumb;
          contentSource = "web"; // curated full content — no on-open refetch/AI
        }
      }

      const params: unknown[] = [feed.id, feed.user_id, title, storyUrl, excerpt, content || excerpt, publishedAt, imageUrl, contentSource, postIds];
      const fence = xWorkFence(usage.lease, params);
      const saved = await query(
          `INSERT INTO articles (feed_id, user_id, title, url, excerpt, content, published_at, image_url, content_source, x_news_post_ids)
           SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10 WHERE ${fence}
           ON CONFLICT (user_id, url) DO NOTHING`,
          params,
        );
      await usage.lease.renew();
      if (saved.rowCount) outcome.new_articles++; else outcome.unchanged_articles++;
    }

    const progressParams: unknown[] = [JSON.stringify({ last_synced_at: new Date().toISOString(), x_news_state: window.state }), feed.id, feed.user_id, newsQuery];
    const progressFence = xWorkFence(usage.lease, progressParams);
    await query(
      `UPDATE feeds SET extraction_config = coalesce(extraction_config,'{}'::jsonb)||$1::jsonb WHERE id = $2 AND user_id=$3
       AND extraction_config->>'news_query'=$4 AND ${progressFence}`, progressParams,
    );

    return { status: "success", fetched: stories.length, inserted: outcome.new_articles,
      extra: { updated: outcome.updated_articles, unchanged: outcome.unchanged_articles, lookback_hours: window.hours } };
  } catch (err: unknown) {
    console.error("fetch-x-news error:", err);
    await logError({
      source: "api",
      functionName: "fetch-x-news",
      message: (err as Error)?.message || String(err),
    });
    return { status: "error", message: (err as Error)?.message || String(err), httpStatus: 500 };
  } finally {
    // Retain actual partial library effects even if a later record failed.
    if (context && Object.values(outcome).some(Boolean)) await recordXNewsOutcome(context, outcome);
  }
}
