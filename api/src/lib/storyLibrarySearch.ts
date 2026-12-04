import {storyLibraryQuery} from './storyLibraryQuery.js';

/** Full-history GIN discovery, then exact positional checks in result order.
 * No candidate limit: older exact matches remain reachable even when arbitrarily
 * many newer documents contain the words but not the requested phrases. */
export function storyLibrarySearch(userId:string,term:string,subjects:string[],feedIds:string[],tagIds:string[]) {
  const search=storyLibraryQuery(term,subjects);
  return {sql:`WITH candidates AS MATERIALIZED (
      SELECT a.id,a.published_at FROM articles a
      WHERE a.user_id=$1 AND coalesce(a.content_source,'') NOT IN ('story_update','adapter_record')
        AND (cardinality($3::uuid[])=0 OR a.feed_id=ANY($3::uuid[]))
        AND (cardinality($4::uuid[])=0 OR EXISTS(
          SELECT 1 FROM article_tags t WHERE t.article_id=a.id AND t.tag_id=ANY($4::uuid[])))
        AND a.search_vec @@ ${search.candidateSql}
    ), matched AS MATERIALIZED (
      SELECT c.id,c.published_at
      FROM (SELECT id,published_at FROM candidates
        ORDER BY published_at DESC NULLS LAST,id DESC) c
      CROSS JOIN LATERAL (
        SELECT 1 FROM articles exact
        WHERE exact.id=c.id AND exact.user_id=$1 AND exact.search_vec @@ ${search.sql}
        OFFSET 0
      ) checked
      ORDER BY c.published_at DESC NULLS LAST,c.id DESC LIMIT 25
    )
    SELECT a.id,a.title,a.url,a.excerpt,left(coalesce(nullif(a.ai_summary,''),a.content,a.excerpt),16000) AS body
    FROM matched c JOIN articles a ON a.id=c.id AND a.user_id=$1
    ORDER BY c.published_at DESC NULLS LAST,c.id DESC`,
    values:[userId,search.values,feedIds,tagIds]};
  // OFFSET 0 is an intentional optimizer fence: don't pull exact checks into
  // candidate discovery and decompress every historical positional vector.
  // LIMIT belongs AFTER exact checks; body loading belongs AFTER that limit.
}
