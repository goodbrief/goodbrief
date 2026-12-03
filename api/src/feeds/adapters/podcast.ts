import { isSourceStopped } from "../following.js";
import { query } from "../../lib/db.js";
import { persistPodcastEpisodes } from "../../lib/podcastEpisodes.js";
import { parsePodcastFeed, resolvePodcastRssUrl, type PodcastFeedDocument } from "../../lib/podcastRss.js";
import { fetchPodcastRss, podcastFetchFailure } from "../../lib/podcastRssFetch.js";
import type { FeedRow, SyncContext, SyncResult } from "../types.js";

export async function syncPodcast(feed: FeedRow, _ctx: SyncContext): Promise<SyncResult> {
  if (_ctx.isCron && isSourceStopped(feed)) return { status: "skipped", reason: "Source stopped; history retained" };
  try {
    const cfg = feed.extraction_config || {};
    const fetchSafe = fetchPodcastRss;
    const loadDocument = async (url: string): Promise<PodcastFeedDocument> => {
      const response = await fetchSafe(url);
      if (!response.ok) throw Object.assign(new Error(`Podcast RSS returned ${response.status}`), { httpStatus: 502 });
      const parsed = parsePodcastFeed(await response.text());
      if (!parsed.episodes.length) throw Object.assign(new Error("RSS feed contains no playable audio episodes"), { httpStatus: 422 });
      return parsed;
    };

    let document: PodcastFeedDocument;
    try {
      document = await loadDocument(feed.url);
    } catch (initialError) {
      const appleShowId = String(cfg.apple_show_id || "");
      if (!/^\d{5,}$/.test(appleShowId)) throw initialError;

      // Apple stores the current publisher feed URL for a stable collection
      // ID. Only consult it after a real feed failure, so healthy feeds do not
      // incur an extra directory request every hour.
      const recoveredUrl = await resolvePodcastRssUrl(appleShowId, fetchSafe);
      if (recoveredUrl === feed.url) throw initialError;
      document = await loadDocument(recoveredUrl);
      await query(
        `UPDATE feeds SET url = $1 WHERE id = $2 AND user_id = $3`,
        [recoveredUrl, feed.id, feed.user_id],
      );
      feed.url = recoveredUrl;
    }

    const inserted = await persistPodcastEpisodes(feed, document, Number(cfg.history_limit) || 20);

    // Keep feed identity current when discovery/manual add used a placeholder.
    await query(
      `UPDATE feeds
          SET title = CASE WHEN title = url OR title = 'Podcast' THEN $1 ELSE title END,
              extraction_config = COALESCE(extraction_config, '{}'::jsonb) || $2::jsonb
        WHERE id = $3`,
      [document.title, JSON.stringify({ author: document.author, language: document.language, artwork_url: document.imageUrl, site_url: document.siteUrl }), feed.id],
    );

    return {
      status: "success",
      fetched: document.episodes.length,
      inserted,
    };
  } catch (error: unknown) {
    return { status: "error", ...podcastFetchFailure(error) };
  }
}
