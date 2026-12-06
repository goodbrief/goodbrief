CREATE OR REPLACE FUNCTION public.search_articles_full(_user_id text, _query text, _limit integer DEFAULT 50) RETURNS SETOF public.articles
    LANGUAGE sql STABLE
    AS $$
  WITH search_query AS (SELECT websearch_to_tsquery('english', _query) AS q), candidates AS (
    SELECT a.id, ts_rank(a.search_vec, search_query.q) AS rank
    FROM public.articles a CROSS JOIN search_query
    WHERE a.user_id = _user_id AND a.search_vec @@ search_query.q
    UNION ALL
    SELECT pt.article_id, ts_rank(pt.search_vec, search_query.q) AS rank
    FROM public.podcast_transcripts pt
    JOIN public.articles a ON a.id = pt.article_id AND a.user_id = _user_id
    CROSS JOIN search_query
    WHERE pt.user_id = _user_id AND pt.search_vec @@ search_query.q
    UNION ALL
    SELECT c.article_id, ts_rank(to_tsvector('english', coalesce(article_chat_payload(c.content)->>'text','')), search_query.q) AS rank
    FROM public.article_comments c
    JOIN public.articles a ON a.id=c.article_id AND a.user_id=_user_id
    CROSS JOIN search_query
    WHERE c.user_id=_user_id
      AND to_tsvector('english', coalesce(article_chat_payload(c.content)->>'text','')) @@ search_query.q
  ), ranked AS (SELECT id,max(rank) AS rank FROM candidates GROUP BY id)
  SELECT a.* FROM ranked JOIN public.articles a ON a.id=ranked.id
  WHERE a.user_id=_user_id
    AND NOT EXISTS (SELECT 1 FROM public.feeds f WHERE f.id=a.feed_id AND f.feed_subtype='classifieds' AND f.user_id=_user_id)
  ORDER BY ranked.rank DESC,a.published_at DESC LIMIT _limit;
$$;
