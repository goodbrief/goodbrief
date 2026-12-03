import { queryRows } from "./db.js";
import { RECAP_CANDIDATE_ORDER } from "./feedRecapPolicy.js";

export interface RecapArticle extends Record<string, unknown> {
  id?: string;
  feed_id?: string;
  title?: string;
  url?: string;
  feed_title?: string;
  feed_url?: string;
  feed_type?: string;
  include_in_recaps?: boolean;
  recap_signal_only?: boolean;
  recap_section?: string;
  recap_prompt?: string;
  recap_priority?: string;
  recap_placement?: string;
  podcast_transcript_status?: string;
  ai_summary?: string;
  content?: string;
  excerpt?: string;
  image_url?: string;
  content_source?: string;
  published_at?: Date | string;
  saved_at?: Date | string;
}

/** Two indexed, owner-bound ranges, not a full-library COALESCE/date scan.
 * UNION prevents a newly arrived AND newly completed article appearing twice.
 * Source/participation/signal/topical gates remain in the shared recap path.
 */
export const RECAP_CANDIDATES_SQL = `
  WITH candidate_ids AS (
    SELECT id FROM articles
     WHERE user_id=$1 AND created_at >= $2 AND created_at < $3
    UNION
    SELECT id FROM articles
     WHERE user_id=$1 AND recap_ready_at >= $2 AND recap_ready_at < $3
  )
  SELECT a.id, a.title, a.excerpt, a.content, a.url, a.image_url,
         a.published_at, a.created_at AS saved_at, a.ai_summary, a.feed_id,
         f.title AS feed_title, f.feed_type, f.url AS feed_url, f.exclude_from_all,
         f.include_in_recaps, f.recap_signal_only, f.recap_prompt,
         f.recap_priority, f.recap_placement,
         f.extraction_config->>'recap_section' AS recap_section,
         pt.status AS podcast_transcript_status
    FROM articles a JOIN candidate_ids c ON a.id=c.id AND a.user_id=$1
    LEFT JOIN feeds f ON f.id=a.feed_id AND f.user_id=a.user_id
    LEFT JOIN podcast_transcripts pt ON pt.article_id=a.id AND pt.user_id=a.user_id
   WHERE COALESCE(f.recap_signal_only,false)=$4
     -- Do not consume a post-cutoff summary through its older arrival branch;
     -- reserve it for the next window instead of presenting it twice.
     AND (a.recap_ready_at IS NULL OR a.recap_ready_at < $3
          OR COALESCE(f.feed_type,'') NOT IN ('publication','youtube','podcast'))
     AND (
       (a.created_at >= $2 AND a.created_at < $3)
       OR (f.feed_type IN ('publication','youtube','podcast')
           AND NULLIF(btrim(a.ai_summary),'') IS NOT NULL
           AND a.recap_ready_at >= $2 AND a.recap_ready_at < $3)
     )
     AND (
       (f.feed_type IN ('publication','youtube','podcast') AND NULLIF(btrim(a.ai_summary),'') IS NOT NULL)
       -- Backfill protection applies at ARRIVAL, not at generation/retry time.
       OR a.published_at >= a.created_at - INTERVAL '7 days'
     )
   ORDER BY ${RECAP_CANDIDATE_ORDER}
   LIMIT $5`;

export function recapCandidatesSql(sourceTypes?: readonly string[]) {
  return sourceTypes ? RECAP_CANDIDATES_SQL.replace("   ORDER BY", "     AND (CASE WHEN f.url LIKE 'bookmarks://%' THEN 'bookmarks' ELSE COALESCE(f.feed_type,'rss') END)=ANY($6::text[])\n   ORDER BY") : RECAP_CANDIDATES_SQL;
}
export function fetchRecapCandidates(userId: string, start: Date, end: Date, signalOnly: boolean, limit: number, sourceTypes?: readonly string[]) {
  return queryRows<RecapArticle & { published_at: Date; saved_at: Date }>(recapCandidatesSql(sourceTypes), [userId, start.toISOString(), end.toISOString(), signalOnly, limit, ...(sourceTypes ? [sourceTypes] : [])]);
}
