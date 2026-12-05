WITH manifest AS (
  SELECT DISTINCT v->>'storage' AS storage, v->>'key' AS key
  FROM jsonb_array_elements($1::jsonb) AS m(v)
), paths AS (
  SELECT storage, key FROM manifest WHERE storage = 'profiles.preferences'
  UNION
  SELECT storage, split_part(key, '.', 1) FROM manifest WHERE storage = 'profiles.preferences'
  UNION
  SELECT storage, key FROM manifest
  WHERE storage IN ('feeds','feeds.extraction_config','stories.research_config',
                    'stories.auto_enrich_schedule (serialized JSON)','dataset_automations','dataset_fields')
), selectors AS (
  SELECT storage, key, ('strict $' || string_agg(
    CASE part
      WHEN '*' THEN ' ? (@.type() == "object").*'
      WHEN '[]' THEN ' ? (@.type() == "array")[*]'
      ELSE ' ? (@.type() == "object" && exists (@.' || to_json(part)::text ||
           ')).' || to_json(part)::text
    END,
    '' ORDER BY ord))::jsonpath AS selector
  FROM paths CROSS JOIN LATERAL unnest(string_to_array(key,'.')) WITH ORDINALITY AS s(part,ord)
  GROUP BY storage,key
), stored_docs(storage,owner,doc) AS (
  SELECT 'profiles.preferences', user_id, preferences FROM profiles
  UNION ALL SELECT 'feeds',user_id,jsonb_strip_nulls(to_jsonb(f) - 'extraction_config') FROM feeds f
  UNION ALL SELECT 'feeds.extraction_config',user_id,extraction_config FROM feeds
  UNION ALL SELECT 'stories.research_config',user_id,research_config FROM stories
  UNION ALL SELECT 'dataset_automations',user_id,jsonb_strip_nulls(to_jsonb(a)) FROM dataset_automations a
  UNION ALL SELECT 'dataset_fields',user_id,jsonb_strip_nulls(to_jsonb(d)) FROM dataset_fields d
), object_schedules AS MATERIALIZED (
  SELECT user_id, auto_enrich_schedule FROM stories WHERE id=ANY($2::uuid[])
), docs(storage,owner,doc) AS (
  SELECT * FROM stored_docs WHERE $2::uuid[] IS NULL
  UNION ALL SELECT 'stories.auto_enrich_schedule (serialized JSON)',user_id,auto_enrich_schedule::jsonb
    FROM object_schedules
), present AS (
  SELECT s.storage,s.key,d.owner,
    bool_or(v NOT IN ('null'::jsonb,'{}'::jsonb,'[]'::jsonb)
      AND (jsonb_typeof(v) <> 'string' OR btrim(v #>> '{}') <> '')) AS filled
  FROM selectors s JOIN docs d USING (storage)
  JOIN profiles p ON p.user_id=d.owner
  CROSS JOIN LATERAL jsonb_path_query(d.doc,s.selector,'{}',true) AS hits(v)
  GROUP BY s.storage,s.key,d.owner
)
SELECT s.storage,s.key,count(p.owner) AS profiles_having_key,
       count(p.owner) FILTER (WHERE p.filled) AS profiles_non_empty
FROM selectors s LEFT JOIN present p USING (storage,key)
GROUP BY s.storage,s.key ORDER BY s.storage,s.key;

SELECT count(*) AS singleton_rows,
       count(next_report_at) AS non_empty_timers
FROM source_health_admin_schedule;

-- The two materialized story-feed switches share an owner and parent.
-- "false" is a configured value. Report disagreements before choosing a side.
SELECT k.key,
       count(DISTINCT s.user_id) AS profiles_with_projection,
       count(DISTINCT s.user_id) FILTER (WHERE k.actual IS DISTINCT FROM k.expected)
         AS profiles_with_conflict
FROM stories s JOIN feeds f ON f.user_id=s.user_id AND f.id=s.update_feed_id
CROSS JOIN LATERAL (VALUES
  ('exclude_from_all',to_jsonb(NOT f.exclude_from_all),
   coalesce(s.research_config->'show_in_all','true'::jsonb)),
  ('include_in_recaps',to_jsonb(f.include_in_recaps),
   coalesce(s.research_config->'include_in_recaps','true'::jsonb))
) AS k(key,actual,expected)
GROUP BY k.key ORDER BY k.key;
