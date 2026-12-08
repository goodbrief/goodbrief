import { isSourceStopped } from "../following.js";
/**
 * YouTube feed adapter. Body moved verbatim from the POST /youtube route
 * (feedsRoutes.post("/youtube") in routes/feeds.ts): channel/handle
 * resolution, uploads-playlist fetch, shorts filtering, article INSERTs, and
 * optional Gemini AI summaries (extraction_config.ai_summary_enabled) with
 * the bounded retry budget + youtube-recap self-call. Auth/body parsing, the
 * feed SELECT, and sync-state stamping now live in the route wrapper
 * (resolveFeedForSync / recordSyncOutcome).
 */

import { query, queryRows } from "../../lib/db.js";
import { normalizePreviewText, truncatePreview } from "../../lib/previewText.js";
import { normalizeYouTubeUrl } from "../../lib/youtubeSource.js";
import { apiIngress, loadBalancerApiUrl } from "../../lib/apiIngress.js";
import { getSecret } from "../../lib/secrets.js";
import { logError } from "../../lib/errorLogger.js";
import { reportProcessingFailure, resolveProcessingFailure } from "../../lib/processingFailures.js";
import { recordYouTubeSummaryFailure, youtubeSummaryFailure } from '../../lib/youtubeSummaryFailure.js';
import {
  callGeminiStream,
  getModelPref,
  getUserPrefs,
  getYouTubeSummaryPrompt,
} from "../../lib/gemini.js";
import type { FeedRow, SyncContext, SyncResult } from "../types.js";
import {
  buildGuardedYouTubeSummaryPrompt,
  isUnavailableYouTubeMetadata,
  isUnavailableYouTubeResponse,
} from "../../lib/youtubeAvailability.js";
import { UNTRUSTED_DATA_RULE } from "../../lib/promptFence.js";

export async function syncYoutube(feed: FeedRow, ctx: SyncContext): Promise<SyncResult> {
  if (ctx.isCron && isSourceStopped(feed)) return { status: "skipped", reason: "Source stopped; history retained" };
  try {
    const userId = feed.user_id;
    const feed_id = feed.id;

    let rawId: string;
    try { rawId = normalizeYouTubeUrl(feed.url).slice("youtube://".length); }
    catch (error: unknown) { return { status: "error", message: (error as Error).message, httpStatus: 400 }; }

    const prefs = await getUserPrefs(userId);
    const youtubeApiKey =
      prefs.api_keys?.youtube || (await getSecret("YOUTUBE_API_KEY"));
    if (!youtubeApiKey)
      return {
        status: "error",
        message: "YouTube API key not configured.",
        httpStatus: 400,
      };

    const MIN_DURATION_SECONDS = 15 * 60;

    // Resolve channel ID
    let resolvedChannelId = rawId;
    let playlistId: string | null = null;

    if (rawId.startsWith("playlist:")) {
      playlistId = rawId.replace("playlist:", "");
    } else if (rawId.startsWith("@")) {
      const handle = rawId.substring(1);
      const res = await fetch(
        `https://www.googleapis.com/youtube/v3/channels?part=id,snippet&forHandle=${encodeURIComponent(handle)}&key=${youtubeApiKey}`,
      );
      const data = (await res.json());
      if (!res.ok || !data.items?.length) {
        const errMsg = data.error?.message || "Channel not found";
        await logError({
          source: "api",
          functionName: "fetch-youtube",
          userId,
          message: `YouTube channel lookup failed for @${handle}: ${errMsg}`,
          details: { feed_id, status: res.status, error: data.error },
        });
        return { status: "error", message: errMsg, httpStatus: 500 };
      }
      resolvedChannelId = data.items[0].id;
      const channelTitle = data.items[0].snippet?.title;
      if (channelTitle && feed.title === rawId) {
        await query(`UPDATE feeds SET title = $1 WHERE id = $2`, [
          channelTitle,
          feed_id,
        ]);
      }
    }

    const uploadsPlaylistId = playlistId || resolvedChannelId.replace(/^UC/, "UU");
    const playlistUrl = `https://www.googleapis.com/youtube/v3/playlistItems?${new URLSearchParams({ part: "snippet", playlistId: uploadsPlaylistId, maxResults: "15", key: youtubeApiKey })}`;
    const videosRes = await fetch(playlistUrl);
    const videosData = (await videosRes.json());

    if (!videosRes.ok) {
      const errMsg = videosData.error?.message || "YouTube API error";
      await logError({
        source: "api",
        functionName: "fetch-youtube",
        userId,
        message: `YouTube API error for feed ${feed_id}: ${errMsg}`,
        details: { feed_id, status: videosRes.status, error: videosData.error },
      });
      return { status: "error", message: errMsg, httpStatus: 500 };
    }

    const items = videosData.items || [];

    // Filter shorts
    const videoIds = items
      .map((i) => i.snippet?.resourceId?.videoId)
      .filter(Boolean);
    const shortsSet = new Set<string>();
    const availableVideoIds = new Set<string>();
    let videoDetailsResolved = false;

    if (videoIds.length > 0) {
      const detailsRes = await fetch(
        `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,status&id=${videoIds.join(",")}&key=${youtubeApiKey}`,
      );
      const detailsData = (await detailsRes.json());
      if (detailsRes.ok) {
        videoDetailsResolved = true;
        for (const vid of detailsData.items || []) {
          if (vid.status?.privacyStatus !== "private") availableVideoIds.add(vid.id);
          const dur = vid.contentDetails?.duration || "";
          const match = dur.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
          if (match) {
            const totalSecs =
              parseInt(match[1] || "0") * 3600 +
              parseInt(match[2] || "0") * 60 +
              parseInt(match[3] || "0");
            if (totalSecs > 0 && totalSecs < MIN_DURATION_SECONDS)
              shortsSet.add(vid.id);
          }
        }
      }
    }

    let inserted = 0;
    for (const item of items) {
      const videoId = item.snippet?.resourceId?.videoId;
      if (!videoId || shortsSet.has(videoId)) continue;
      const snippet = item.snippet || {};
      if (isUnavailableYouTubeMetadata({ title: snippet.title, description: snippet.description })) continue;
      // videos.list omits private/deleted IDs even when playlistItems still
      // exposes a placeholder. Only apply the omission test when that lookup
      // itself succeeded, otherwise a transient Data API failure must not hide
      // the whole playlist.
      if (videoDetailsResolved && !availableVideoIds.has(videoId)) continue;

      try {
        await query(
          `INSERT INTO articles (user_id, feed_id, title, url, excerpt, content, published_at, image_url, content_source)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'youtube')
           ON CONFLICT (user_id, url) DO NOTHING`,
          [
            userId,
            feed_id,
            snippet.title || "Untitled",
            `https://www.youtube.com/watch?v=${videoId}`,
            truncatePreview(normalizePreviewText(snippet.description || ""), 300),
            snippet.description || "",
            snippet.publishedAt || new Date().toISOString(),
            snippet.thumbnails?.high?.url ||
              snippet.thumbnails?.default?.url ||
              "",
          ],
        );
        inserted++;
      } catch {
        /* skip */
      }
    }

    // AI summaries if enabled
    const extractionConfig = (feed.extraction_config) || {};
    if (extractionConfig.ai_summary_enabled) {
      // Auto-summarize ONLY the channel's most recent episode. Older episodes
      // stay summarize-on-open (ArticleView triggers it) — this keeps both
      // enabling ai_summary on a channel with history and the first sync of a
      // freshly added channel (~15 stored videos) from burning Gemini tokens
      // on a backlog the user may never read.
      //
      // Bounded auto-retry on that one episode: try at ingest, then +2h, +24h,
      // +48h. The +2h catches late-night uploads in time for the morning recap
      // (Gemini's YouTube ingestion usually clears within an hour or two).
      // After 4 total attempts stop — user can still manually retry from the
      // article.
      const unsummarized = await queryRows(
        `SELECT a.id, a.title, a.url, a.excerpt, a.content, a.published_at,
                f.title AS feed_title, a.ai_summary_attempts
         FROM articles a LEFT JOIN feeds f ON f.id = a.feed_id
         WHERE a.feed_id = $1 AND a.user_id = $2 AND a.ai_summary IS NULL AND a.content_source = 'youtube'
           AND a.ai_summary_attempts < 4
           AND NOT EXISTS (SELECT 1 FROM source_health_work h WHERE h.user_id=a.user_id AND h.work_key='youtube:'||a.id
             AND (h.state='suspended' OR h.next_retry_at>now()))
           AND lower(btrim(a.title)) NOT IN ('private video', 'deleted video', 'unavailable video')
           AND (a.ai_summary_last_attempt_at IS NULL
                OR a.ai_summary_last_attempt_at < NOW() - CASE a.ai_summary_attempts
                                                          WHEN 0 THEN INTERVAL '2 hours'
                                                          WHEN 1 THEN INTERVAL '2 hours'
                                                          WHEN 2 THEN INTERVAL '22 hours'
                                                          ELSE INTERVAL '24 hours'
                                                        END)
           AND a.id = (SELECT id FROM articles
                     WHERE feed_id = $1 AND user_id = $2 AND content_source = 'youtube'
                       AND lower(btrim(title)) NOT IN ('private video', 'deleted video', 'unavailable video')
                     ORDER BY published_at DESC LIMIT 1)`,
        [feed_id, userId],
      );

      if (unsummarized.length > 0) {
        const model = await getModelPref(userId, "youtube_summary");

        const ytPrompt = await getYouTubeSummaryPrompt(userId);

        for (const article of unsummarized) {
          try {
            const guardedPrompt = buildGuardedYouTubeSummaryPrompt({
              title: article.title,
              url: article.url,
              feedTitle: article.feed_title,
              publishedAt: article.published_at,
              description: article.content || article.excerpt,
            }, ytPrompt);
            const summary = await callGeminiStream({
              userId,
              feature: "youtube-summary",
              model,
              system: UNTRUSTED_DATA_RULE,
              executionMode: ctx.isCron ? "automatic" : "interactive",
              contents: [
                {
                  role: "user",
                  parts: [
                    { fileData: { mimeType: "video/*", fileUri: article.url } },
                    { text: guardedPrompt },
                  ],
                },
              ],
            });

            if (isUnavailableYouTubeResponse(summary)) {
              throw new Error('Unavailable video');
            }

            if (!summary?.trim()) throw new Error('Empty YouTube summary');
            if (summary) {
              await query(
                `UPDATE articles SET ai_summary = $1, recap_ready_at = now() WHERE id = $2 AND user_id = $3`,
                [summary, article.id, userId],
              );
              await resolveProcessingFailure(userId, `youtube:${article.id}`);
              // Trigger YouTube recap (self-call)
              const cronSecret = await getSecret("CRON_SECRET");
              const baseUrl = apiIngress() === "load-balancer" ? loadBalancerApiUrl().origin
                : `http://localhost:${process.env.PORT || 8080}`;
              fetch(`${baseUrl}/api/digests/youtube-recap`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${cronSecret}`,
                },
                body: JSON.stringify({
                  article_id: article.id,
                  user_id: userId,
                }),
              }).catch(() => {});
            }
          } catch (e: unknown) {
            const failure=youtubeSummaryFailure(e);
            const recorded=await recordYouTubeSummaryFailure(userId,article.id,failure);
            await logError({
              source: ctx.isCron ? "cron" : "api",
              functionName: "fetch-youtube-summary",
              userId,
              level: failure.managed ? "warn" : "error",
              message: failure.error,
              details: { article_id: article.id,diagnostics:failure.diagnostics,managed_source:failure.managed,
                provider:failure.diagnostics.provider,model:failure.diagnostics.model,key_id:failure.diagnostics.keyId },
              ...(!failure.managed?{error:e}:{}),
            });
            if(recorded.recorded) await reportProcessingFailure({ userId, job: `youtube:${article.id}`, title: article.title,
              articleId: article.id, stage: "YouTube video summary", error: new Error(failure.error),diagnostics:failure.diagnostics, automatic: ctx.isCron,
              outcome: recorded.retrying ? "retrying" : "stopped" });
          }
        }
      }
    }

    return { status: "success", fetched: items.length, inserted };
  } catch (err: unknown) {
    console.error("fetch-youtube error:", err);
    await logError({
      source: "api",
      functionName: "fetch-youtube",
      message: (err as Error)?.message || String(err),
      details: { stack: (err as Error)?.stack || null },
    });
    return {
      status: "error",
      message: (err as Error)?.message || String(err),
      httpStatus: 500,
    };
  }
}
