-- Run inside BEGIN/ROLLBACK after defining pg_temp.gb_search / gb_matches
-- from the actual SQL exports in api/src/lib/articleSearch.ts, returning jsonb.
DO $$
DECLARE owner_a text; owner_b text; feed_a uuid; feed_b uuid; ids uuid[] := '{}';
  item uuid; foreign_item uuid; got uuid; i integer; kind text; n integer;
BEGIN
  SELECT user_id,id INTO STRICT owner_a,feed_a FROM feeds WHERE feed_subtype IS NULL LIMIT 1;
  SELECT user_id,id INTO STRICT owner_b,feed_b FROM feeds WHERE user_id<>owner_a AND feed_subtype IS NULL LIMIT 1;
  FOR i IN 1..6 LOOP
    INSERT INTO articles(user_id,feed_id,title,url,excerpt,content,ai_summary,published_at)
    VALUES(owner_a,feed_a,CASE WHEN i=1 THEN 'gbvisualneedle gbvisualneedle' ELSE 'Synthetic result' END,
      'https://example.invalid/'||gen_random_uuid(),
      CASE WHEN i=2 THEN 'gbvisualneedle' ELSE '' END,
      CASE WHEN i=3 THEN '<p>gbvisualneedle</p>' ELSE '' END,
      CASE WHEN i=4 THEN 'gbvisualneedle' ELSE '' END,
      '2026-01-01'::timestamptz + i*interval '1 day') RETURNING id INTO item;
    ids := array_append(ids,item);
  END LOOP;
  INSERT INTO podcast_transcripts(article_id,feed_id,user_id,audio_url,transcript_text)
    VALUES(ids[5],feed_a,owner_a,'https://example.invalid/audio','A gbvisualneedle transcript');
  INSERT INTO article_comments(article_id,user_id,content)
    VALUES(ids[6],owner_a,'__ai_chat__{"role":"assistant","text":"A gbvisualneedle reply"}');
  SELECT (r->>'id')::uuid INTO got FROM pg_temp.gb_search(owner_a,'gbvisualneedle',1) r;
  IF got<>ids[6] THEN RAISE EXCEPTION 'Newest chat-only result lost before LIMIT'; END IF;
  SELECT count(*) INTO n FROM pg_temp.gb_search(owner_a,'gbvisualneedle',50);
  IF n<>6 THEN RAISE EXCEPTION 'Expected six indexed source matches, got %',n; END IF;
  FOR i IN 1..6 LOOP
    kind := (ARRAY['title','excerpt','content','summary','transcript','chat'])[i];
    IF NOT EXISTS(SELECT 1 FROM pg_temp.gb_matches(owner_a,'gbvisualneedle',ids) r
      WHERE r->>'kind'=kind AND r->>'article_id'=ids[i]::text
        AND r->>'headline' LIKE '%<mark>gbvisualneedle</mark>%')
      THEN RAISE EXCEPTION 'Missing highlighted % snippet',kind; END IF;
  END LOOP;
  UPDATE articles SET title='gbcrossalpha',ai_summary='gbcrossbeta' WHERE id=ids[1];
  IF NOT EXISTS(SELECT 1 FROM pg_temp.gb_matches(owner_a,'gbcrossalpha gbcrossbeta',ids) r
    WHERE r->>'kind'='article') THEN RAISE EXCEPTION 'Cross-field match not explained'; END IF;
  INSERT INTO articles(user_id,feed_id,title,url,published_at)
    VALUES(owner_b,feed_b,'Foreign fixture','https://example.invalid/'||gen_random_uuid(),now()) RETURNING id INTO foreign_item;
  INSERT INTO article_comments(article_id,user_id,content)
    VALUES(foreign_item,owner_a,'__ai_chat__{"role":"user","text":"gbforeignvisual"}');
  IF EXISTS(SELECT 1 FROM pg_temp.gb_search(owner_b,'gbvisualneedle',50))
    OR EXISTS(SELECT 1 FROM pg_temp.gb_matches(owner_b,'gbvisualneedle',ids))
    OR EXISTS(SELECT 1 FROM pg_temp.gb_search(owner_a,'gbforeignvisual',50))
    OR EXISTS(SELECT 1 FROM pg_temp.gb_matches(owner_a,'gbforeignvisual',ARRAY[foreign_item]))
    THEN RAISE EXCEPTION 'Owner/parent isolation failed'; END IF;
  RAISE NOTICE 'PASS: date before limit, all source highlights, cross-field queries, owner/parent isolation';
END $$;
