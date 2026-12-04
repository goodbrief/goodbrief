import { articleFeedPredicate } from "../adapters/registry.js";
// The publication marker keeps the exclusion effective even after the engine is disabled.
export const chronologicalArticlePredicate = `${articleFeedPredicate} AND a.content_source IS DISTINCT FROM 'adapter_record'`;

// UI search is chronological before LIMIT. MCP defaults to newest-first with
// an explicit relevance option. Reuse the same indexed, owner-scoped sources.
export function buildChronologicalSearchSql(light = false): string { return `
WITH recent AS MATERIALIZED (
  SELECT a.id,a.published_at,a.search_vec FROM articles a JOIN feeds f ON f.id=a.feed_id
  WHERE a.user_id=$1 AND f.user_id=$1 AND ${chronologicalArticlePredicate}
  ORDER BY a.published_at DESC NULLS LAST,a.id DESC LIMIT greatest(256,$3::int*8)
), recent_hits AS MATERIALIZED (
  SELECT id,published_at FROM recent WHERE search_vec @@ websearch_to_tsquery('english',$2)
  ORDER BY published_at DESC NULLS LAST,id DESC LIMIT $3
), direct_matches AS (
  SELECT * FROM recent_hits UNION ALL (
    WITH full_matches AS MATERIALIZED (
      SELECT a.id,a.published_at FROM articles a JOIN feeds f ON f.id=a.feed_id
      WHERE a.user_id=$1 AND f.user_id=$1 AND ${chronologicalArticlePredicate}
        AND a.search_vec @@ websearch_to_tsquery('english',$2)
        AND (SELECT count(*) FROM recent_hits)<$3
        AND (SELECT count(*) FROM recent)=greatest(256,$3::int*8)
    ) SELECT * FROM full_matches ORDER BY published_at DESC NULLS LAST,id DESC LIMIT $3
  )
), transcript_matches AS (
  SELECT a.id,a.published_at FROM articles a JOIN feeds f ON f.id=a.feed_id
  WHERE a.user_id=$1 AND f.user_id=$1 AND ${chronologicalArticlePredicate}
    AND a.id IN (SELECT pt.article_id FROM podcast_transcripts pt WHERE pt.user_id=$1
      AND pt.search_vec @@ websearch_to_tsquery('english',$2))
  ORDER BY a.published_at DESC NULLS LAST,a.id DESC LIMIT $3
), chat_matches AS (
  SELECT a.id,a.published_at FROM articles a JOIN feeds f ON f.id=a.feed_id
  WHERE a.user_id=$1 AND f.user_id=$1 AND ${chronologicalArticlePredicate}
    AND a.id IN (SELECT c.article_id FROM article_comments c WHERE c.user_id=$1
      AND to_tsvector('english',coalesce(article_chat_payload(c.content)->>'text','')) @@ websearch_to_tsquery('english',$2))
  ORDER BY a.published_at DESC NULLS LAST,a.id DESC LIMIT $3
), attachment_matches AS (
  SELECT a.id,a.published_at FROM articles a JOIN feeds f ON f.id=a.feed_id
  WHERE a.user_id=$1 AND f.user_id=$1 AND ${chronologicalArticlePredicate}
    AND a.id IN (SELECT x.article_id FROM article_attachments x WHERE x.user_id=$1
      AND x.search_vec @@ websearch_to_tsquery('english',$2))
  ORDER BY a.published_at DESC NULLS LAST,a.id DESC LIMIT $3
), page AS MATERIALIZED (
  SELECT * FROM (
    SELECT * FROM direct_matches UNION SELECT * FROM transcript_matches
    UNION SELECT * FROM chat_matches UNION SELECT * FROM attachment_matches
  ) candidates ORDER BY published_at DESC NULLS LAST,id DESC LIMIT $3
)
SELECT ${light ? `a.id,a.feed_id,a.title,left(coalesce(a.excerpt,''),1000) AS excerpt,
  a.url,a.image_url,a.published_at,a.created_at,a.is_read,a.is_starred,a.content_source,a.note_folder,
  (a.ai_summary IS NOT NULL) AS has_ai_summary` : 'a.*'},f.title AS feed_title,f.icon AS feed_icon,f.feed_type,
  COALESCE((SELECT json_agg(at.tag_id) FROM article_tags at WHERE at.article_id=a.id),'[]'::json) AS tag_ids
FROM page p JOIN articles a ON a.id=p.id JOIN feeds f ON f.id=a.feed_id
WHERE a.user_id=$1 AND f.user_id=$1 AND ${chronologicalArticlePredicate}
ORDER BY p.published_at DESC NULLS LAST,p.id DESC`; }
export const chronologicalSearchSql = buildChronologicalSearchSql();
export const lightChronologicalSearchSql = buildChronologicalSearchSql(true);

// Only generate snippets for the bounded result set. Combined article text
// explains queries whose terms span fields, e.g. title AND summary.
export function buildSearchMatchesSql(includeTranscripts = true): string { return `
WITH q AS (SELECT websearch_to_tsquery('english',$2) AS query), sources AS (
  SELECT a.id AS article_id,field.kind,field.body,NULL::uuid AS message_id,NULL::text AS role,
    field.priority,NULL::uuid AS attachment_id,NULL::text AS attachment_name
  FROM articles a CROSS JOIN LATERAL (VALUES
    ('title',coalesce(a.title,''),1),
    ('summary',coalesce(a.ai_summary,''),2),
    ('excerpt',coalesce(a.excerpt,''),3),
    ('content',regexp_replace(coalesce(a.content,''),'<[^>]+>',' ','g'),4),
    ('article',concat_ws(' ',a.title,a.excerpt,a.ai_summary,
      regexp_replace(coalesce(a.content,''),'<[^>]+>',' ','g')),5)
  ) field(kind,body,priority)
  WHERE a.user_id=$1 AND a.id=ANY($3::uuid[])
  UNION ALL
  SELECT pt.article_id,'transcript',pt.transcript_text,NULL::uuid,NULL::text,6,NULL::uuid,NULL::text
  FROM podcast_transcripts pt JOIN articles a ON a.id=pt.article_id AND a.user_id=$1
  WHERE ${includeTranscripts ? "true" : "false"} AND pt.user_id=$1 AND pt.article_id=ANY($3::uuid[])
  UNION ALL
  SELECT c.article_id,'chat',article_chat_payload(c.content)->>'text',c.id,
    article_chat_payload(c.content)->>'role',7,NULL::uuid,NULL::text
  FROM article_comments c JOIN articles a ON a.id=c.article_id AND a.user_id=$1
  WHERE c.user_id=$1 AND c.article_id=ANY($3::uuid[])
  UNION ALL
  SELECT x.article_id,'attachment',x.file_name || E'\n' || x.extracted_text,NULL::uuid,NULL::text,8,x.id,x.file_name
  FROM article_attachments x JOIN articles a ON a.id=x.article_id AND a.user_id=$1
  WHERE x.user_id=$1 AND x.article_id=ANY($3::uuid[])
), matching AS (
  SELECT DISTINCT ON (s.article_id,s.kind,s.attachment_id) s.*
  FROM sources s CROSS JOIN q WHERE to_tsvector('english',coalesce(s.body,'')) @@ q.query
  ORDER BY s.article_id,s.kind,s.attachment_id,ts_rank(to_tsvector('english',coalesce(s.body,'')),q.query) DESC,s.message_id
)
SELECT m.article_id,m.kind,m.message_id,m.role,m.attachment_id,m.attachment_name,
  ts_headline('english',regexp_replace(m.body,'<[^>]+>',' ','g'),q.query,
    'StartSel=<mark>, StopSel=</mark>, MaxFragments=2, MaxWords=30, MinWords=12') AS headline
FROM matching m CROSS JOIN q
WHERE m.kind<>'article' OR NOT EXISTS (
  SELECT 1 FROM matching other WHERE other.article_id=m.article_id AND other.priority<5
)
ORDER BY m.article_id,m.priority`; }
export const searchMatchesSql = buildSearchMatchesSql();

// Shared indexed candidates for bounded, filter-before-limit MCP search.
export function rankedArticleCandidatesSql(includeTranscripts: boolean): string {
  return `WITH q AS (SELECT websearch_to_tsquery('english',$2) AS query), candidates AS (
    SELECT a.id,ts_rank(a.search_vec,q.query) AS rank FROM articles a CROSS JOIN q
    WHERE a.user_id=$1 AND a.search_vec @@ q.query
    UNION ALL
    SELECT pt.article_id,ts_rank(pt.search_vec,q.query) AS rank FROM podcast_transcripts pt
    JOIN articles a ON a.id=pt.article_id AND a.user_id=$1 CROSS JOIN q
    WHERE ${includeTranscripts ? "true" : "false"} AND pt.user_id=$1 AND pt.search_vec @@ q.query
    UNION ALL
    SELECT c.article_id,ts_rank(to_tsvector('english',coalesce(article_chat_payload(c.content)->>'text','')),q.query) AS rank
    FROM article_comments c JOIN articles a ON a.id=c.article_id AND a.user_id=$1 CROSS JOIN q
    WHERE c.user_id=$1 AND to_tsvector('english',coalesce(article_chat_payload(c.content)->>'text','')) @@ q.query
    UNION ALL
    SELECT x.article_id,ts_rank(x.search_vec,q.query) AS rank FROM article_attachments x
    JOIN articles a ON a.id=x.article_id AND a.user_id=$1 CROSS JOIN q
    WHERE x.user_id=$1 AND x.search_vec @@ q.query
  ), ranked AS (SELECT id,max(rank) AS rank FROM candidates GROUP BY id)`;
}

// Do not return executable HTML. Only the database's mark delimiters become
// highlighting; all source text stays React-escaped text in the client.
export function headlineParts(headline: string): { text: string; match: boolean }[] {
  return headline.split(/(<mark>.*?<\/mark>)/gs).filter(Boolean).map(part => ({
    text: part.startsWith('<mark>') ? part.slice(6,-7) : part,
    match: part.startsWith('<mark>'),
  }));
}
