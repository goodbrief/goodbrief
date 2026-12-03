import type { ArticleRow, FeedRow } from "@/types/apiRows";
import { newsletterFor } from "@/adapters/registry";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/firebase-auth";
import type { Feed, Article, Tag } from "@/types/rss";

export async function fetchFeeds(): Promise<Feed[]> {
  const data = await http.get<FeedRow[]>("/api/feeds");
  return (data || []).map((f) => ({
    id: f.id,
    title: f.title,
    url: f.url,
    category: f.category || "Uncategorized",
    icon: f.icon || "📡",
    feedType: (f.feed_type as Feed["feedType"]) || "rss",
    feedSubtype: f.feed_subtype || undefined,
    extractionConfig: f.extraction_config,
    newsletterAddress: f.newsletter_address || undefined,
    excludeFromAll: f.exclude_from_all ?? false,
    includeInRecaps: f.include_in_recaps ?? true,
    recapSignalOnly: f.recap_signal_only ?? false,
    recapPrompt: f.recap_prompt || undefined,
    recapPriority: f.recap_priority ?? "normal",
    recapPlacement: f.recap_placement ?? "topics",
    syncStatus: f.sync_status ?? null,
  }));
}

export async function addFeed(feed: Omit<Feed, "id">, opts?: { extractionConfig?: Record<string, unknown> }): Promise<Feed> {
  if (!getCurrentUser()) throw new Error("Not authenticated");

  const row: Record<string, unknown> = {
    title: feed.title,
    url: feed.url,
    category: feed.category,
    icon: feed.icon,
  };
  if (feed.feedType) row.feed_type = feed.feedType;
  if (feed.feedSubtype) row.feed_subtype = feed.feedSubtype;
  if (feed.excludeFromAll !== undefined) row.exclude_from_all = feed.excludeFromAll;
  if (feed.includeInRecaps !== undefined) row.include_in_recaps = feed.includeInRecaps;
  if (feed.recapSignalOnly !== undefined) row.recap_signal_only = feed.recapSignalOnly;
  if (feed.recapPrompt !== undefined) row.recap_prompt = feed.recapPrompt;
  if (feed.recapPriority !== undefined) row.recap_priority = feed.recapPriority;
  if (feed.recapPlacement !== undefined) row.recap_placement = feed.recapPlacement;
  if (opts?.extractionConfig && Object.keys(opts.extractionConfig).length > 0) {
    row.extraction_config = opts.extractionConfig;
  }
  const data = await http.post<FeedRow>("/api/feeds", row);
  const newFeed = {
    id: data.id,
    title: data.title,
    url: data.url,
    category: data.category || "Uncategorized",
    icon: data.icon || "📡",
    feedType: (data.feed_type || "rss") as Feed["feedType"],
    feedSubtype: data.feed_subtype || undefined,
    excludeFromAll: data.exclude_from_all ?? false,
    includeInRecaps: data.include_in_recaps ?? true,
    recapSignalOnly: data.recap_signal_only ?? false,
    recapPrompt: data.recap_prompt || undefined,
    recapPriority: (data.recap_priority ?? "normal") as Feed["recapPriority"],
    recapPlacement: (data.recap_placement ?? "topics") as Feed["recapPlacement"],
  };
  // Auto-sync on add (fire-and-forget)
  if (newFeed.feedType !== "agent_news") syncFeed(newFeed.id).catch(console.error);
  return newFeed;
}

/** Add a Yahoo Finance RSS feed for a ticker symbol, hidden from All Articles by default. */
export async function addTickerFeed(symbol: string, label: string): Promise<void> {
  if (!getCurrentUser()) throw new Error("Not authenticated");

  const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;

  // Avoid duplicates — GET /api/feeds supports an exact-url filter
  const existing = await http.get<FeedRow[]>("/api/feeds", { query: { url } });
  if (existing && existing.length > 0) return;

  const data = await http.post<FeedRow>("/api/feeds", {
    title: label,
    url,
    category: "Markets",
    icon: "📈",
    feed_type: "rss",
    exclude_from_all: true,
    include_in_recaps: false,
  });
  // Kick off initial sync in background
  syncFeed(data.id).catch(console.error);
}

/** Remove the Yahoo Finance RSS feed for a ticker symbol if it was auto-created. */
export async function removeTickerFeed(symbol: string): Promise<void> {
  if (!getCurrentUser()) return;

  const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;
  // Best-effort cleanup — the old shim call ignored errors, preserve that.
  try {
    const existing = await http.get<FeedRow[]>("/api/feeds", { query: { url } });
    for (const f of existing || []) {
      await http.del(`/api/feeds/${f.id}`);
    }
  } catch {
    // ignore — deletion is opportunistic
  }
}

export async function addNewsletterFeed(title: string, category: string, feedSubtype?: string): Promise<Feed & { feedUrl?: string; newsletterType?: string }> {
  if (!getCurrentUser()) throw new Error("Not authenticated");

  const icon = newsletterFor(feedSubtype)?.nav.emoji ?? "📧";

  const data = await http.post<FeedRow>("/api/feeds", {
    title,
    category,
    icon,
    feed_type: "newsletter",
    feed_subtype: feedSubtype || null,
    exclude_from_all: feedSubtype ? true : false, // structured feeds excluded from all by default
    include_in_recaps: feedSubtype ? false : true,
  });
  return {
    id: data.id,
    title: data.title,
    url: data.url,
    category: data.category || "Uncategorized",
    icon,
    feedType: "newsletter",
    feedSubtype: feedSubtype,
    newsletterAddress: data.newsletter_address,
    newsletterType: "resend",
    excludeFromAll: feedSubtype ? true : false,
    includeInRecaps: feedSubtype ? false : true,
    recapSignalOnly: false,
    recapPrompt: undefined,
  };
}

export async function updateFeedSettings(feedId: string, settings: {
  exclude_from_all?: boolean;
  include_in_recaps?: boolean;
  recap_signal_only?: boolean;
  recap_prompt?: string | null;
  recap_priority?: "normal" | "high";
  recap_placement?: "topics" | "research";
}): Promise<void> {
  await http.patch(`/api/feeds/${feedId}`, settings);
}

/** Patch one or more keys inside feeds.extraction_config. The merge now happens
 *  server-side (`extraction_config || patch` JSONB concat), so unrelated keys
 *  like last_success_at / consecutive_errors are preserved and the old
 *  read-merge-write race is gone. Note: jsonb || can overwrite keys (including
 *  setting them to null) but can NOT delete them — same limitation as the old
 *  client-side {...current, ...patch} merge. */
export async function patchExtractionConfig(feedId: string, patch: Record<string, unknown>): Promise<void> {
  await http.patch(`/api/feeds/${feedId}`, { extraction_config_patch: patch });
}

export async function importFeedsToDb(feeds: Omit<Feed, "id">[]): Promise<number> {
  if (!getCurrentUser()) throw new Error("Not authenticated");

  const rows = feeds.map((f) => ({
    title: f.title,
    url: f.url,
    category: f.category,
    icon: f.icon || "📡",
  }));

  const data = await http.post<{ inserted: number }>("/api/feeds/import", { feeds: rows });
  return data?.inserted || 0;
}

export async function deleteFeed(feedId: string): Promise<void> {
  // Articles, crawler_data_points and feed_sync_status CASCADE server-side.
  await http.del(`/api/feeds/${feedId}`);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("Timeout")), ms)),
  ]);
}

export async function syncFeed(feedId: string): Promise<{ fetched: number; inserted: number }> {
  if (!getCurrentUser()) throw new Error("Not authenticated");
  return http.post("/api/feeds/fetch", { feed_id: feedId });
}

export async function syncYouTubeChannel(feedId: string): Promise<{ fetched: number; inserted: number }> {
  if (!getCurrentUser()) throw new Error("Not authenticated");
  return http.post("/api/feeds/youtube", { feed_id: feedId });
}

export async function syncPodcastFeed(feedId: string): Promise<{ fetched: number; inserted: number }> {
  if (!getCurrentUser()) throw new Error("Not authenticated");
  return http.post("/api/feeds/podcast", { feed_id: feedId });
}

export async function syncXFeed(feedId: string, subtype?: string): Promise<{ fetched: number; inserted: number; updated?: number; unchanged?: number; lookback_hours?: number; skipped?: boolean; reason?: string }> {
  if (!getCurrentUser()) throw new Error("Not authenticated");
  const path = subtype === "news" ? "/api/feeds/x/news" : "/api/feeds/x/fetch";
  return http.post(path, { feed_id: feedId });
}

/** Sync a single feed, routing to the correct backend based on feed type. */
export async function syncSingleFeed(feed: Feed): Promise<void> {
  if (feed.feedType === "agent_news") return; // Push-only: nothing to fetch.
  if (feed.feedType === "youtube") {
    await syncYouTubeChannel(feed.id);
  } else if (feed.feedType === "podcast") {
    await syncPodcastFeed(feed.id);
  } else if (feed.feedType === "publication") {
    await http.post("/api/feeds/publication", { feed_id: feed.id });
  } else if (feed.feedType === "x") {
    await syncXFeed(feed.id, feed.feedSubtype);
  } else if (feed.feedType === "crawler") {
    if (!getCurrentUser()) throw new Error("Not authenticated");
    await http.post("/api/feeds/crawl", { feed_id: feed.id });
  } else {
    await syncFeed(feed.id);
  }
}

export async function syncAllFeeds(feedIds: string[], feeds?: Feed[]): Promise<void> {
  // A bulk refresh is not an explicit request to resume stopped subscriptions.
  const sources = feeds ?? await fetchFeeds();
  const eligible = new Set(sources.filter(f => f.feedType !== "agent_news" && (f.extractionConfig as Record<string, unknown> | undefined)?.paused !== true).map(f => f.id));
  feedIds = feedIds.filter(id => eligible.has(id));
  feeds = sources;
  const rssFeedIds = feeds
    ? feedIds.filter(id => { const f = feeds.find(ff => ff.id === id); return f?.feedType !== 'youtube' && f?.feedType !== 'podcast' && f?.feedType !== 'x'; })
    : feedIds;
  const ytFeedIds = feeds
    ? feedIds.filter(id => { const f = feeds.find(ff => ff.id === id); return f?.feedType === 'youtube'; })
    : [];
  const podcastFeedIds = feeds
    ? feedIds.filter(id => { const f = feeds.find(ff => ff.id === id); return f?.feedType === 'podcast'; })
    : [];
  const publicationFeedIds = feeds
    ? feedIds.filter(id => { const f = feeds.find(ff => ff.id === id); return f?.feedType === 'publication'; })
    : [];
  const xFeedIds = feeds
    ? feedIds.filter(id => { const f = feeds.find(ff => ff.id === id); return f?.feedType === 'x'; })
    : [];

  await Promise.allSettled([
    ...rssFeedIds.filter(id => !publicationFeedIds.includes(id)).map((id) => withTimeout(syncFeed(id), 30000)),
    ...ytFeedIds.map((id) => withTimeout(syncYouTubeChannel(id), 30000)),
    ...podcastFeedIds.map((id) => withTimeout(syncPodcastFeed(id), 180000)),
    ...publicationFeedIds.map((id) => withTimeout(http.post("/api/feeds/publication", { feed_id: id }), 600000)),
    ...xFeedIds.map((id) => {
      const f = feeds?.find(ff => ff.id === id);
      return withTimeout(syncXFeed(id, f?.feedSubtype), 30000);
    }),
  ]);
}

const PAGE_SIZE = 50;

// Enriched rows from GET /api/articles | POST /api/articles/search carry flat
// feed_title / feed_icon / feed_type columns and a tag_ids array — no more
// client-side feeds/article_tags joins.
function mapArticle(a: ArticleRow, opts?: { light?: boolean }): Article {
  return {
    id: a.id, feedId: a.feed_id, feedTitle: a.feed_title || "Unknown",
    title: a.title, excerpt: a.excerpt || "", content: a.content || "",
    url: a.url, publishedAt: a.published_at, isRead: a.is_read,
    isStarred: a.is_starred, tags: a.tag_ids || [],
    imageUrl: a.image_url, contentSource: a.content_source || "feed",
    feedType: a.feed_type || "rss",
    aiSummary: a.ai_summary || undefined,
    chatMatch: a.chat_match || undefined,
    searchMatches: a.search_matches || undefined,
    noteFolder: a.note_folder ?? null,
    // light list rows carry no content/ai_summary — the reader fetches the
    // full row on open (GET /:id) and flips this to true.
    contentLoaded: opts?.light ? false : true,
  };
}
const mapLightArticle = (a: ArticleRow) => mapArticle(a, { light: true });

// ─── Top stories (relevance-sorted 24h clusters) ────────────────────────────
export interface TopCluster {
  id: string;
  title: string;
  importance: number;
  category: string;
  computedAt: string;
  articles: Article[];
}

interface TopClusterRow extends Omit<TopCluster, "articles" | "computedAt"> {
  computed_at: string;
  articles: ArticleRow[];
}

export async function fetchTopStories(): Promise<TopCluster[]> {
  const data = await http.get<{ clusters: TopClusterRow[] }>("/api/articles/top-stories");
  return (data?.clusters || []).map((cl) => ({
    id: cl.id, title: cl.title, importance: cl.importance, category: cl.category || "Other",
    computedAt: cl.computed_at, articles: (cl.articles || []).map(mapLightArticle),
  }));
}

/** Recompute clusters for the current user (fired after a manual sync-all).
 *  No-ops server-side unless preferences.top_stories_enabled. */
export interface ClusterRunResult {
  status: "ok" | "skipped" | "error";
  clusters?: number;
  articles?: number;
  reason?: string;
}

export async function triggerTopStoriesCluster(): Promise<ClusterRunResult> {
  const result = await http.post<ClusterRunResult>("/api/articles/cluster-top", {});
  if (result.status === "error") {
    throw new Error(result.reason || "Top-stories ranking failed");
  }
  return result;
}

export async function fetchArticles(opts?: { feedId?: string; feedIds?: string[]; excludeFeedIds?: string[]; excludeHidden?: boolean; feedType?: string; category?: string; unreadOnly?: boolean; starredOnly?: boolean; tagId?: string; tagIds?: string[]; datasetId?: string; noteFolder?: string | null; offset?: number; limit?: number }): Promise<Article[]> {
  const limit = opts?.limit ?? PAGE_SIZE;
  const offset = opts?.offset ?? 0;

  // All list fetches are `light` (no content/ai_summary — 8-60 kB per row was
  // ~97% of the payload); the reader fetches the full row on open.

  // Story view: articles linked to a story (server joins story_articles).
  // The old client path returned ALL linked articles; the endpoint caps at 200.
  if (opts?.datasetId) {
    const rows = await http.get<ArticleRow[]>("/api/articles", {
      timeoutMs: 25000,
      query: { story_id: opts.datasetId, limit: 200, light: true },
    });
    return (rows || []).map(mapLightArticle);
  }

  // Tag filter: AND-intersection now happens server-side
  // (tag_ids → HAVING COUNT(DISTINCT tag_id) = n).
  const tagIdsToFilter = opts?.tagIds?.length ? opts.tagIds : opts?.tagId ? [opts.tagId] : [];
  // exclude_hidden / feed_type / category are filtered server-side via the
  // feeds JOIN (no client-side feed-id lists needed — and no feeds-loaded
  // dependency before the first fetch). include_recaps: recap articles from
  // hidden feeds still surface in "All Articles".
  const excludeIds = opts?.excludeFeedIds ?? [];
  const globalAll = !opts?.feedId && !(opts?.feedIds && opts.feedIds.length > 0);
  const rows = await http.get<ArticleRow[]>("/api/articles", {
      timeoutMs: 25000,
    query: {
      tag_ids: tagIdsToFilter.length ? tagIdsToFilter : undefined,
      feed_id: opts?.feedId,
      feed_ids: opts?.feedIds && opts.feedIds.length > 0 ? opts.feedIds : undefined,
      exclude_feed_ids: excludeIds.length > 0 ? excludeIds : undefined,
      exclude_hidden: opts?.excludeHidden ? true : undefined,
      feed_type: opts?.feedType || undefined,
      category: opts?.category || undefined,
      include_recaps: (opts?.excludeHidden || excludeIds.length > 0) && globalAll && !opts?.feedType && !opts?.category ? true : undefined,
      is_read: opts?.unreadOnly ? false : undefined,
      is_starred: opts?.starredOnly ? true : undefined,
      note_folder: opts?.noteFolder !== undefined && opts.noteFolder !== null ? opts.noteFolder : undefined,
      limit,
      offset,
      light: true,
    },
  });
  return (rows || []).map(mapLightArticle);
}

export async function searchArticles(query: string, options: { signal?: AbortSignal } = {}): Promise<Article[]> {
  // Rows come back enriched (feed_title/feed_icon/tag_ids) — no follow-up
  // feeds / article_tags queries needed.
  const rows = await http.post<ArticleRow[]>("/api/articles/search", { query, limit: 50, light: true, defer_matches: true },
    { signal: options.signal, timeoutMs: 25000 });
  // Keep search metadata (including chat matches) aligned with ordinary reads.
  return (rows || []).map(mapLightArticle);
}

export type SearchMatchUpdate = Pick<Article, "id" | "searchMatches" | "chatMatch">;
export async function fetchSearchMatches(query: string, articleIds: string[], options: { signal?: AbortSignal } = {}): Promise<SearchMatchUpdate[]> {
  if (!articleIds.length) return [];
  const rows = await http.post<Pick<ArticleRow, "id" | "search_matches" | "chat_match">[]>("/api/articles/search/matches", { query, article_ids: articleIds },
    { signal: options.signal, timeoutMs: 25000 });
  return rows.map(row => ({ id: row.id, searchMatches: row.search_matches || [], chatMatch: row.chat_match || undefined }));
}

export async function updateArticle(id: string, updates: { is_read?: boolean; is_starred?: boolean }): Promise<void> {
  await http.patch(`/api/articles/${id}`, updates);
}

// On-demand posts behind an X news story (costs paid X post-reads — button-triggered only).
export async function fetchXStoryPosts(articleId: string): Promise<{ content: string }> {
  const data = await http.post<{ success: boolean; error?: string; content: string }>("/api/articles/x-story-posts", { article_id: articleId });
  if (!data?.success) throw new Error(data?.error || "Failed to load story posts");
  return { content: data.content };
}

export async function fetchArticleContent(
  articleId: string,
  url: string,
  title: string,
  allowAiSummary = false,
): Promise<{ content: string; source: string; extractionFailed: boolean }> {
  const data = await http.post<{ success: boolean; error?: string; content: string; source: string; extraction_failed?: boolean }>("/api/articles/fetch-content", {
    article_id: articleId,
    url,
    title,
    allow_ai_summary: allowAiSummary,
  });
  if (!data?.success) throw new Error(data?.error || "Failed to fetch content");
  return { content: data.content, source: data.source, extractionFailed: data.extraction_failed === true };
}

export async function fetchTags(): Promise<Tag[]> {
  const data = await http.get<Tag[]>("/api/tags");
  return (data || []).map((t) => ({ id: t.id, name: t.name, color: t.color || "hsl(175, 50%, 38%)" }));
}

export async function createTagInDb(name: string): Promise<Tag> {
  if (!getCurrentUser()) throw new Error("Not authenticated");
  const hue = Math.floor(Math.random() * 360);
  const color = `hsl(${hue}, 50%, 45%)`;
  const data = await http.post<Tag>("/api/tags", { name, color });
  return { id: data.id, name: data.name, color: data.color || color };
}

export async function addTagToArticle(articleId: string, tagId: string): Promise<void> {
  await http.put(`/api/articles/${articleId}/tags/${tagId}`);
}

export async function removeTagFromArticle(articleId: string, tagId: string): Promise<void> {
  await http.del(`/api/articles/${articleId}/tags/${tagId}`);
}

/** `/api/digests/generate` answers 200 with a per-user `results[]`; a failed or
 *  skipped run carries its reason THERE, not in a top-level `error`. Checking
 *  only `data.error` reported "Digest generated!" for runs that never produced
 *  one — e.g. a user without an API key. (Audit 2026-08-02.) */
export interface DigestRunResponse {
  error?: string;
  results?: { status?: string; error?: string; reason?: string }[];
}
export function digestRunIsPending(data: DigestRunResponse | null | undefined): boolean {
  return !data?.error && Array.isArray(data?.results) && data.results.some(r => r?.status === "queued" || r?.status === "running");
}
export function assertDigestRunSucceeded(data: DigestRunResponse | null | undefined): void {
  if (data?.error) throw new Error(String(data.error));
  const results: DigestRunResponse["results"] = Array.isArray(data?.results) ? data.results : [];
  if (!results.length) throw new Error("No recap was generated.");
  const ok = results.filter((r) => r?.status === "ok" || r?.status === "success" || r?.status === "empty");
  if (ok.length) return;
  const first = results[0] || {};
  const reason = first.error || first.reason || first.status || "no recap was produced";
  throw new Error(String(reason));
}
