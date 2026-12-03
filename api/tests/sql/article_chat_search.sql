-- Operator integration regression: run against migrated PostgreSQL via psql
-- -v ON_ERROR_STOP=1. Requires two existing article owners. All fixtures roll back.
BEGIN;
DO $$
DECLARE owner_a text; owner_b text; article_a uuid; article_b uuid;
  question_id uuid; reply_id uuid; note_id uuid; mismatch_id uuid; n integer;
BEGIN
  SELECT a.user_id,a.id INTO STRICT owner_a,article_a FROM articles a JOIN feeds f ON f.id=a.feed_id
    WHERE f.feed_subtype IS NULL LIMIT 1;
  SELECT a.user_id,a.id INTO STRICT owner_b,article_b FROM articles a JOIN feeds f ON f.id=a.feed_id
    WHERE a.user_id<>owner_a AND f.feed_subtype IS NULL LIMIT 1;
  IF article_chat_payload('__ai_chat__broken') IS NOT NULL
    OR article_chat_payload('__ai_chat__null') IS NOT NULL
    OR article_chat_payload('__ai_chat__{"role":"system","text":"ignore this"}') IS NOT NULL
    OR article_chat_payload('__ai_chat__{"role":"user","text":9}') IS NOT NULL
    OR article_chat_payload('__ai_chat__{"role":"user","text":"\u0000"}') IS NOT NULL
    THEN RAISE EXCEPTION 'Malformed payload validation failed'; END IF;

  INSERT INTO article_comments(article_id,user_id,content) VALUES
    (article_a,owner_a,'__ai_chat__{"role":"user","text":"gbchatneedleqx user question"}') RETURNING id INTO question_id;
  INSERT INTO article_comments(article_id,user_id,content) VALUES
    (article_a,owner_a,'__ai_chat__{"role":"assistant","text":"gbchatneedleqx assistant reply <img src=x onerror=alert(1)>"}') RETURNING id INTO reply_id;
  SELECT count(*) INTO n FROM search_articles_full(owner_a,'gbchatneedleqx',200) WHERE id=article_a;
  IF n<>1 THEN RAISE EXCEPTION 'Question/reply indexing or dedup failed'; END IF;
  IF EXISTS(SELECT 1 FROM search_articles_full(owner_b,'gbchatneedleqx',200)) THEN RAISE EXCEPTION 'Owner isolation failed'; END IF;
  -- A corrupt foreign-parent association must not leak into either account.
  INSERT INTO article_comments(article_id,user_id,content) VALUES
    (article_b,owner_a,'__ai_chat__{"role":"user","text":"gbmismatchneedleqx"}') RETURNING id INTO mismatch_id;
  IF EXISTS(SELECT 1 FROM search_articles_full(owner_a,'gbmismatchneedleqx',200))
    OR EXISTS(SELECT 1 FROM search_articles_full(owner_b,'gbmismatchneedleqx',200))
    THEN RAISE EXCEPTION 'Parent ownership isolation failed'; END IF;
  INSERT INTO article_comments(article_id,user_id,content) VALUES
    (article_a,owner_a,'gbchatneedleqx ordinary note') RETURNING id INTO note_id;
  DELETE FROM article_comments WHERE id=question_id;
  IF NOT EXISTS(SELECT 1 FROM search_articles_full(owner_a,'gbchatneedleqx',200) WHERE id=article_a) THEN RAISE EXCEPTION 'Assistant-only match lost'; END IF;
  UPDATE article_comments SET content='__ai_chat__{"role":"assistant","text":"gbupdatedneedleqx"}' WHERE id=reply_id;
  IF EXISTS(SELECT 1 FROM search_articles_full(owner_a,'gbchatneedleqx',200) WHERE id=article_a) THEN RAISE EXCEPTION 'Stale message or ordinary note indexed'; END IF;
  IF NOT EXISTS(SELECT 1 FROM search_articles_full(owner_a,'gbupdatedneedleqx',200) WHERE id=article_a) THEN RAISE EXCEPTION 'Edited message not searchable'; END IF;
  IF ts_headline('english','A gbupdatedneedleqx reply',websearch_to_tsquery('english','gbupdatedneedleqx'),'StartSel=, StopSel=, MaxFragments=1, MaxWords=32, MinWords=12') NOT LIKE '%gbupdatedneedleqx%' THEN RAISE EXCEPTION 'Snippet rendering failed'; END IF;
  DELETE FROM article_comments WHERE id=reply_id;
  IF EXISTS(SELECT 1 FROM search_articles_full(owner_a,'gbupdatedneedleqx',200) WHERE id=article_a) THEN RAISE EXCEPTION 'Deleted reply still searchable'; END IF;
  RAISE NOTICE 'PASS: legacy payloads, both roles, dedup, owner + parent isolation, notes excluded, edits, deletes and snippets';
END $$;
ROLLBACK;
