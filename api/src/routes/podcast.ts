import { delegatedAccountStatus } from "../lib/delegatedAccess.js";
import { readerOrigin } from "../lib/publicOrigins.js";
import { userTimeZone } from "../lib/scheduleTimeZone.js";
import { scheduleTimeZone } from "../lib/cloudResources.js";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { adapterRecaps } from "../adapters/registry.js";
/**
 * Followed-podcast discovery/transcription routes plus the separate personal
 * RSS feed containing generated audio versions of GoodBrief recaps.
 */
import { Hono } from "hono";
import { requireAuth, requireCron } from "../middleware/auth.js";
import { query, queryOne, queryRows } from "../lib/db.js";
import { extractApplePodcastId, parsePodcastFeed, resolvePodcastRssUrl } from "../lib/podcastRss.js";
import { processPodcastEpisode, publicProcessingError } from "../lib/podcastProcessing.js";
import { fetchPodcastRss, podcastFetchFailure } from "../lib/podcastRssFetch.js";
import { LLMKeyRequiredError } from "../lib/llmCredentials.js";
import { LLMBudgetError } from "../lib/llmUsage.js";
import crypto from "node:crypto";
import { publicPodcastEnclosureUrl, publicPodcastFeedUrl } from "../lib/publicPodcastUrl.js";
import { recapAudioHeaders, recapAudioMime, recapAudioObject, recapAudioProof, signRecapAudioUrl, verifyRecapAudioProof } from "../lib/recapAudioStorage.js";

export const podcastRoutes = new Hono();

/** Escape XML special characters. */
function escXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Format seconds as HH:MM:SS for iTunes duration. */
function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

/** RFC 2822 date format for RSS pubDate. */
function rfc2822(d: Date): string {
  return d.toUTCString();
}

/** Human label for digest type. */
function digestLabel(type: string): string {
  const labels: Record<string, string> = {
    morning: "Morning Briefing",
    evening: "Evening Recap",
    ...Object.fromEntries(adapterRecaps.map(r => [r.id, r.title])),
    podcast_episode: "Podcast Episode Brief",
  };
  return labels[type] || type.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/* ─── Get existing token (authenticated) ──────────────────────────────────── */

podcastRoutes.get("/token", requireAuth, async (c) => {
  const userId = c.get("userId");
  const row = await queryOne(
    `SELECT podcast_feed_token FROM profiles WHERE user_id = $1`,
    [userId],
  );
  return c.json({ token: row?.podcast_feed_token || null });
});

/* ─── Followed podcast discovery / preview ───────────────────────────────── */

podcastRoutes.post("/discover", requireAuth, async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const term = String(body?.query || "").trim();
    if (term.length < 2) return c.json({ results: [] });
    const response = await fetch(
      `https://itunes.apple.com/search?media=podcast&entity=podcast&limit=24&term=${encodeURIComponent(term)}`,
      { headers: { "User-Agent": "GoodBrief/1.0" } },
    );
    if (!response.ok) throw new Error(`Apple Podcasts search returned ${response.status}`);
    const data = await response.json();
    const results = (data?.results || []).filter((item) => item.feedUrl).map((item) => ({
      id: String(item.collectionId || item.trackId),
      title: item.collectionName || item.trackName,
      author: item.artistName || "",
      feedUrl: item.feedUrl,
      appleUrl: item.collectionViewUrl || item.trackViewUrl || "",
      artworkUrl: item.artworkUrl600 || item.artworkUrl100 || "",
      genres: item.genres || [],
      episodeCount: item.trackCount || null,
      country: item.country || null,
    }));
    return c.json({ results });
  } catch (error: unknown) {
    console.error("podcast discover error:", error);
    return c.json({ error: "Podcast search is temporarily unavailable", results: [] }, 502);
  }
});

podcastRoutes.post("/preview", requireAuth, async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    if (typeof body?.url !== "string" || !body.url.trim()) return c.json({ error: "Podcast URL required" }, 400);
    const fetchSafe = fetchPodcastRss;
    // Keep the stable Apple directory identity alongside the mutable publisher
    // feed URL. The sync adapter can use it to recover after a host migration.
    const appleShowId = extractApplePodcastId(body.url);
    const feedUrl = await resolvePodcastRssUrl(body.url, fetchSafe);
    const response = await fetchSafe(feedUrl);
    if (!response.ok) return c.json({ error: `Podcast RSS returned ${response.status}` }, 502);
    const podcast = parsePodcastFeed(await response.text());
    if (!podcast.episodes.length) return c.json({ error: "This feed contains no playable audio episodes" }, 422);
    return c.json({
      feedUrl,
      appleShowId,
      title: podcast.title,
      description: podcast.description,
      author: podcast.author,
      siteUrl: podcast.siteUrl,
      artworkUrl: podcast.imageUrl,
      language: podcast.language,
      episodes: podcast.episodes.slice(0, 8).map((episode) => ({
        title: episode.title,
        description: episode.excerpt,
        publishedAt: episode.publishedAt,
        durationSeconds: episode.durationSeconds,
        audioMimeType: episode.audioMimeType,
      })),
    });
  } catch (error: unknown) {
    const failure = podcastFetchFailure(error);
    return c.json({ error: failure.message }, failure.httpStatus as ContentfulStatusCode);
  }
});

/* ─── Podcast episode processing + durable transcript reads ─────────────── */

podcastRoutes.get("/episodes/:articleId", requireAuth, async (c) => {
  const userId = c.get("userId");
  const row = await queryOne(
    `SELECT pt.article_id, pt.status, pt.attempts, pt.error, pt.audio_url,
            pt.audio_mime_type, pt.audio_file_size, pt.duration_seconds,
            pt.language, pt.stt_provider, pt.stt_model, pt.speaker_map,
            pt.metadata, pt.completed_at, pt.updated_at,
            CASE WHEN jsonb_array_length(pt.words) > 0 THEN jsonb_array_length(pt.words)
                 ELSE COALESCE((pt.metadata->>'transcript_word_count')::integer, 0) END AS word_count,
            jsonb_array_length(pt.turns) AS turn_count,
            a.ai_summary
       FROM podcast_transcripts pt JOIN articles a ON a.id = pt.article_id
      WHERE pt.article_id = $1 AND pt.user_id = $2`,
    [c.req.param("articleId"), userId],
  );
  if (!row) return c.json({ error: "Podcast episode not found" }, 404);
  return c.json(row);
});

podcastRoutes.get("/episodes/:articleId/transcript", requireAuth, async (c) => {
  const userId = c.get("userId");
  const includeWords = c.req.query("words") === "true";
  const row = await queryOne(
    `SELECT article_id, status, transcript_text, turns, speaker_map,
            duration_seconds, language${includeWords ? ", words" : ""}
       FROM podcast_transcripts
      WHERE article_id = $1 AND user_id = $2`,
    [c.req.param("articleId"), userId],
  );
  if (!row) return c.json({ error: "Podcast transcript not found" }, 404);
  return c.json(row);
});

podcastRoutes.post("/episodes/:articleId/process", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json().catch(() => ({}));
    const result = await processPodcastEpisode({
      articleId: c.req.param("articleId"),
      userId,
      regenerateSummary: !!body.regenerate,
      retranscribe: !!body.retranscribe,
    });
    return c.json(result);
  } catch (error: unknown) {
    const message = String((error as Error)?.message || error);
    const status = error instanceof LLMKeyRequiredError ? 422 : error instanceof LLMBudgetError ? 429 : /already being processed/i.test(message) ? 409 : /not found/i.test(message) ? 404 : 500;
    // Structured diagnostics are recorded by processPodcastEpisode. Never
    // duplicate a raw provider response (possibly containing URLs/credentials).
    console.error("podcast process error:", publicProcessingError(error));
    return c.json({ error: status === 500 ? publicProcessingError(error) : message }, status as ContentfulStatusCode);
  }
});

/** Drain at most two auto-enabled shows in parallel, outside the feed-sync request. */
podcastRoutes.post("/process-pending", requireCron, async (c) => {
  const candidates = await queryRows(
    `SELECT article_id, user_id FROM (
       SELECT DISTINCT ON (pt.feed_id) pt.article_id, pt.user_id, pt.feed_id,
              pt.status, pt.attempts, pt.processing_started_at, a.published_at
         FROM podcast_transcripts pt
         JOIN articles a ON a.id = pt.article_id
         JOIN feeds f ON f.id = pt.feed_id
         JOIN profiles p ON p.user_id = pt.user_id
        WHERE f.extraction_config->>'auto_transcribe' = 'true'
          AND (f.extraction_config->>'paused') IS DISTINCT FROM 'true'
          AND COALESCE((p.preferences->'podcast_episode_recap'->>'enabled')::boolean, true) = true
        ORDER BY pt.feed_id, a.published_at DESC
     ) latest
     WHERE (status IN ('pending', 'failed')
            OR (status IN ('transcribing', 'mapping', 'summarizing')
                AND processing_started_at < now() - interval '30 minutes'))
       AND attempts < 4
       AND NOT EXISTS (SELECT 1 FROM source_health_work h WHERE h.user_id=latest.user_id AND h.work_key='podcast:'||latest.article_id
         AND (h.state='suspended' OR h.next_retry_at>now()))
     ORDER BY published_at DESC
     LIMIT 2`,
  );
  const results = await Promise.all(candidates.map(async (candidate) => {
    try {
      await processPodcastEpisode({ articleId: candidate.article_id, userId: candidate.user_id, executionMode: "automatic" });
      return { articleId: candidate.article_id, status: "complete" };
    } catch (error: unknown) {
      return { articleId: candidate.article_id, status: "failed", error: publicProcessingError(error).slice(0, 240) };
    }
  }));
  return c.json({ processed: results.length, results });
});

/* ─── Private feed enclosure (no app login, episode capability required) ──── */

const digestIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
podcastRoutes.on(["GET", "HEAD"], "/audio/:digestId/:proof", async (c) => {
  const { digestId, proof } = c.req.param();
  const notFound = () => new Response(null, { status: 404, headers: recapAudioHeaders });
  if (!digestIdPattern.test(digestId) || !/^[0-9a-f]{64}$/.test(proof)) return notFound();
  const episode = await queryOne<{ user_id: string; audio_url: string; podcast_feed_token: string }>(
    `SELECT d.user_id, a.audio_url, p.podcast_feed_token
       FROM recap_audio a JOIN digests d ON d.id=a.digest_id JOIN profiles p ON p.user_id = d.user_id
      WHERE a.id = $1 AND a.audio_url IS NOT NULL AND p.podcast_feed_token IS NOT NULL AND p.approved`,
    [digestId],
  );
  if (!episode || !verifyRecapAudioProof(episode.podcast_feed_token, digestId, proof)) return notFound();
  const status = await delegatedAccountStatus(episode.user_id, "cached");
  if (status === "unavailable") return new Response(null, { status: 503, headers: recapAudioHeaders });
  if (status === "inactive") return notFound();
  const key = recapAudioObject(episode.audio_url, episode.user_id);
  if (!key) return notFound();
  try {
    const url = await signRecapAudioUrl(key);
    const headers = new Headers(recapAudioHeaders);
    headers.set("Location", url);
    return new Response(null, { status: 302, headers });
  } catch {
    console.warn("Recap audio signing failed");
    return new Response(null, { status: 503, headers: recapAudioHeaders });
  }
});

/* ─── RSS Feed (feed capability required) ────────────────────────────────── */

podcastRoutes.get("/:token", async (c) => {
  const token = c.req.param("token");

  const profile = await queryOne(
    `SELECT user_id, preferences->>'time_zone' AS time_zone FROM profiles WHERE podcast_feed_token = $1 AND approved`,
    [token],
  );
  const status = profile && await delegatedAccountStatus(profile.user_id, "cached");
  if (status === "unavailable") return new Response(null, { status: 503, headers: recapAudioHeaders });
  if (status !== "active") return c.text("Feed not found", 404, recapAudioHeaders);

  const episodes = await queryRows<{ id: string; digest_type: string; created_at: Date; audio_url: string;
    kind: string; duration_seconds: number | null; file_size: number | null; content: string | { refs?: { source?: string; title?: string }[] } }>(
    `SELECT a.id, a.kind, d.digest_type, d.created_at, a.audio_url, a.duration_seconds, a.file_size, d.content
     FROM digests d JOIN recap_audio a ON a.digest_id=d.id
     WHERE d.user_id = $1 AND a.audio_url IS NOT NULL
     ORDER BY d.created_at DESC, a.id
     LIMIT 50`,
    [profile.user_id],
  );

  // Feed metadata is anonymous. The profile associates the feed with its owner.
  const feedTitle = "Personal Briefings";
  const feedUrl = publicPodcastFeedUrl(token);
  const reader = readerOrigin();

  const timeZone = userTimeZone(profile, scheduleTimeZone);
  const items = episodes
    .map((ep) => {
      const object = recapAudioObject(ep.audio_url, profile.user_id);
      if (!object || !digestIdPattern.test(ep.id)) return "";
      const enclosure = publicPodcastEnclosureUrl(ep.id, recapAudioProof(token, ep.id));
      const pubDate = rfc2822(new Date(ep.created_at));
      const title = `${digestLabel(ep.digest_type)}${ep.kind==="discussion"?" · Discussion":""} - ${new Date(ep.created_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone })}`;
      let description: string;
      if (ep.digest_type === "youtube_episode" || ep.digest_type === "podcast_episode") {
        const content = typeof ep.content === "string" ? JSON.parse(ep.content) : ep.content;
        const ref = content?.refs?.[0];
        const channel = ref?.source || "";
        const epTitle = ref?.title || "";
        const parts = [channel, epTitle].filter(Boolean).join(" – ");
        description = parts ? `AI-generated recap of "${parts}"` : `AI-generated episode recap`;
      } else {
        description = `AI-generated ${digestLabel(ep.digest_type).toLowerCase()}`;
      }
      return `    <item>
      <title>${escXml(title)}</title>
      <description>${escXml(description)}</description>
      <enclosure url="${escXml(enclosure)}" length="${ep.file_size || 0}" type="${recapAudioMime(object)}"/>
      <guid isPermaLink="false">${ep.id}</guid>
      <pubDate>${pubDate}</pubDate>
      <itunes:duration>${formatDuration(ep.duration_seconds || 0)}</itunes:duration>
      <itunes:episodeType>full</itunes:episodeType>
    </item>`;
    })
    .filter(Boolean)
    .join("\n");

  // Anonymous publisher info. The user is the de-facto publisher and remains
  // identifiable via our DB (token → user_id), but the XML reveals nothing.
  const year = new Date().getFullYear();

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
  xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
  xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${escXml(feedTitle)}</title>
    <link>${reader}</link>
    <description>Personal AI briefings compiled from the listener's own chosen sources. All editorial choices and source content remain the responsibility of the listener. GoodBrief provides the technical infrastructure only.</description>
    <language>en</language>
    <copyright>© ${year} Listener</copyright>
    <itunes:author>Personal Briefings</itunes:author>
    <itunes:owner>
      <itunes:name>Personal Briefings</itunes:name>
      <itunes:email>podcast@example.com</itunes:email>
    </itunes:owner>
    <itunes:image href="${reader}/icon-512.png"/>
    <itunes:category text="News">
      <itunes:category text="Daily News"/>
    </itunes:category>
    <itunes:explicit>false</itunes:explicit>
    <itunes:type>episodic</itunes:type>
    <itunes:block>Yes</itunes:block>
    <itunes:new-feed-url>${escXml(feedUrl)}</itunes:new-feed-url>
    <atom:link href="${escXml(feedUrl)}" rel="self" type="application/rss+xml" xmlns:atom="http://www.w3.org/2005/Atom"/>
${items}
  </channel>
</rss>`;

  return new Response(xml, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      // Per-user feed: don't let shared caches serve it; don't let search engines / podcast directories index it.
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
      "Referrer-Policy": "no-referrer",
    },
  });
});

/* ─── Generate / Regenerate Token (authenticated) ─────────────────────────── */

podcastRoutes.post("/generate-token", requireAuth, async (c) => {
  const userId = c.get("userId");
  const token = crypto.randomUUID();

  await query(
    `UPDATE profiles SET podcast_feed_token = $1 WHERE user_id = $2`,
    [token, userId],
  );

  return c.json({ token });
});
