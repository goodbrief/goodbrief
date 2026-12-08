import { createHash } from "node:crypto";
import { getPool } from "./db.js";
import { stripHiddenHtml } from "./emailHtml.js";
import type { PodcastEpisode, PodcastFeedDocument } from "./podcastRss.js";
import type { FeedRow } from "../feeds/types.js";

function httpUrl(value: string | null | undefined): string | null {
  try {
    const url = new URL(value || "");
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** Last-resort article URL discriminator, not an audio fetch target. A fragment
 * preserves the publisher destination without inventing a remote endpoint. */
function discriminatedUrl(base: string, feedId: string, guid: string): string {
  const url = new URL(base);
  url.hash = `goodbrief-episode-${createHash("sha256").update(`${feedId}\0${guid}`).digest("hex")}`;
  return url.href;
}

type Stored = { id: string; title: string; url: string; episode_guid: string | null; audio_url: string | null;
  status: string | null; has_derived: boolean };
function canAdopt(row: Stored, episode: PodcastEpisode): boolean {
  return row.episode_guid ? row.episode_guid === episode.guid : row.title === episode.title &&
    (row.audio_url === episode.audioUrl || (!row.audio_url && !row.has_derived));
}

/** All entry points share this short, owner/feed-scoped metadata transaction.
 * RSS/network and AI work never run while holding the feed lock. */
export async function persistPodcastEpisodes(feed: FeedRow, document: PodcastFeedDocument, limit: number): Promise<number> {
  const pages = new Map<string, number>();
  const audioOwners = new Map<string, Set<string>>();
  for (const e of document.episodes) {
    const page = httpUrl(e.pageUrl);
    if (page) pages.set(page, (pages.get(page) || 0) + 1);
    const owners = audioOwners.get(e.audioUrl) || new Set<string>();
    owners.add(e.guid); audioOwners.set(e.audioUrl, owners);
  }
  const seen = new Set<string>();
  const episodes = document.episodes.filter(e => {
    if (seen.has(e.guid) || !httpUrl(e.audioUrl)) return false;
    seen.add(e.guid); return true;
  }).slice(0, Math.min(Math.max(limit, 1), 50));
  if (!episodes.length) throw new Error("RSS feed contains no valid HTTP(S) audio episodes");
  const pageFor = (e: PodcastEpisode) => {
    const page = httpUrl(e.pageUrl);
    return page && pages.get(page) === 1 && page !== httpUrl(document.siteUrl) ? page : httpUrl(e.audioUrl)!;
  };
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`podcast-feed:${feed.id}`]);
    const stored = (await client.query<Stored>(
      `SELECT a.id,a.title,a.url,p.episode_guid,p.audio_url,p.status,
              (a.ai_summary IS NOT NULL OR p.transcript_text IS NOT NULL OR
               coalesce(jsonb_array_length(p.words),0)>0 OR coalesce(jsonb_array_length(p.turns),0)>0) AS has_derived
       FROM articles a LEFT JOIN podcast_transcripts p
         ON p.article_id=a.id AND p.user_id=a.user_id AND p.feed_id=a.feed_id
       WHERE a.user_id=$1 AND a.feed_id=$2
         AND (p.episode_guid=ANY($3::text[]) OR a.url=ANY($4::text[]))`,
      [feed.user_id, feed.id, episodes.map(e => e.guid), episodes.flatMap(e => [pageFor(e), e.pageUrl, e.audioUrl])],
    )).rows;
    let inserted = 0;
    for (const e of episodes) {
      let existing = stored.find(row => row.episode_guid === e.guid);
      if (existing?.audio_url && existing.audio_url !== e.audioUrl &&
          [...(audioOwners.get(existing.audio_url) || [])].some(guid => guid !== e.guid) &&
          (existing.has_derived || ["transcribing", "mapping", "summarizing", "complete"].includes(existing.status || ""))) {
        throw new Error("Podcast episode identity conflict: stored audio belongs to another episode. Existing processing is retained; manual review is required.");
      }
      if (!existing) existing = stored.find(row => row.url === pageFor(e) && canAdopt(row, e));
      let articleId = existing?.id;
      if (!articleId) {
        // Global article URL uniqueness can also collide with another followed
        // source. Never attach this episode to that source's article.
        for (const url of [pageFor(e), discriminatedUrl(pageFor(e), feed.id, e.guid)]) {
          const row = (await client.query<{id: string}>(
            `INSERT INTO articles (feed_id,user_id,title,excerpt,content,url,image_url,published_at,content_source)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'podcast')
             ON CONFLICT (user_id,url) DO NOTHING RETURNING id`,
            [feed.id, feed.user_id, e.title, e.excerpt, stripHiddenHtml(e.description), url, e.imageUrl || document.imageUrl, e.publishedAt],
          )).rows[0];
          if (row) { articleId = row.id; inserted++; break; }
          const same = (await client.query<Stored>(
            `SELECT a.id,a.title,a.url,p.episode_guid,p.audio_url,p.status,
                    (a.ai_summary IS NOT NULL OR p.transcript_text IS NOT NULL OR
                     coalesce(jsonb_array_length(p.words),0)>0 OR coalesce(jsonb_array_length(p.turns),0)>0) AS has_derived
             FROM articles a LEFT JOIN podcast_transcripts p ON p.article_id=a.id AND p.user_id=a.user_id AND p.feed_id=a.feed_id
             WHERE a.user_id=$1 AND a.feed_id=$2 AND a.url=$3`, [feed.user_id, feed.id, url],
          )).rows[0];
          if (same && canAdopt(same, e)) { articleId = same.id; break; }
        }
      }
      if (!articleId) throw new Error("Podcast episode identity conflict; existing articles were retained.");
      const update = await client.query(
        `INSERT INTO podcast_transcripts
           (article_id,feed_id,user_id,episode_guid,audio_url,audio_mime_type,audio_file_size,duration_seconds,language,metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
         ON CONFLICT (article_id) DO UPDATE SET
           audio_url=EXCLUDED.audio_url,
           audio_mime_type=coalesce(EXCLUDED.audio_mime_type,podcast_transcripts.audio_mime_type),
           audio_file_size=coalesce(EXCLUDED.audio_file_size,podcast_transcripts.audio_file_size),
           duration_seconds=coalesce(podcast_transcripts.duration_seconds,EXCLUDED.duration_seconds),
           episode_guid=EXCLUDED.episode_guid,updated_at=now()
         WHERE podcast_transcripts.user_id=EXCLUDED.user_id AND podcast_transcripts.feed_id=EXCLUDED.feed_id
           AND (podcast_transcripts.episode_guid IS NULL OR podcast_transcripts.episode_guid=EXCLUDED.episode_guid)`,
        [articleId, feed.id, feed.user_id, e.guid, e.audioUrl, e.audioMimeType, e.audioFileSize,
          e.durationSeconds, document.language, JSON.stringify({rss_author:e.author || document.author,rss_duration_seconds:e.durationSeconds})],
      );
      if (!update.rowCount) throw new Error("Podcast episode identity conflict; existing transcript was retained.");
    }
    await client.query("COMMIT");
    return inserted;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* Preserve the original failure; always release the client. */ }
    throw error;
  } finally { client.release(); }
}
