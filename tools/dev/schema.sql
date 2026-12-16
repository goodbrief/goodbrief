-- PostgreSQL application schema for empty development and test databases.
-- Refresh deliberately after reviewed schema changes; see docs/local-development.md.
--
-- PostgreSQL database dump
--

\restrict RwTqci59vtcKX9b4v0zn267PPGYauNkRAzQSuftw1xkKHQ5Fw7L8ZbgcwrVqIBg

-- Dumped from database version 15.19 (Debian 15.19-1.pgdg13+2)
-- Dumped by pg_dump version 15.19 (Debian 15.19-1.pgdg13+2)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS public;


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: app_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.app_role AS ENUM (
    'admin',
    'user'
);


--
-- Name: article_chat_payload(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.article_chat_payload(raw text) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
    AS $$
DECLARE payload jsonb;
BEGIN
  IF left(raw, 11) IS DISTINCT FROM '__ai_chat__' THEN RETURN NULL; END IF;
  BEGIN payload := substring(raw FROM 12)::jsonb;
  EXCEPTION WHEN data_exception OR program_limit_exceeded THEN RETURN NULL;
  END;
  IF jsonb_typeof(payload) IS DISTINCT FROM 'object'
    OR jsonb_typeof(payload->'role') IS DISTINCT FROM 'string'
    OR payload->>'role' NOT IN ('user', 'assistant')
    OR jsonb_typeof(payload->'text') IS DISTINCT FROM 'string'
    THEN RETURN NULL;
  END IF;
  RETURN payload;
END;
$$;


--
-- Name: articles_search_vec_update(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.articles_search_vec_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.search_vec :=
    setweight(to_tsvector('english', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(NEW.excerpt, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(NEW.ai_summary, '')), 'B') ||
    setweight(to_tsvector('english', regexp_replace(coalesce(NEW.content, ''), '<[^>]+>', ' ', 'g')), 'C');
  RETURN NEW;
END;
$$;


--
-- Name: has_role(text, public.app_role); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_role(_user_id text, _role public.app_role) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND role = _role
  );
$$;


--
-- Name: log_prompt_changes(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.log_prompt_changes() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  prompt_paths text[] := ARRAY[
    'recaps,morning,customPrompt',
    'recaps,evening,customPrompt',
    'recaps,startup_weekly,customPrompt',
    'youtube_episode_recap,customPrompt',
    'podcast_episode_recap,customPrompt'
  ];
  path_str text;
  path_arr text[];
  custom_key text;
  old_custom_prompts jsonb;
  new_custom_prompts jsonb;
  old_val text;
  new_val text;
BEGIN
  IF OLD.preferences IS NOT DISTINCT FROM NEW.preferences THEN RETURN NEW; END IF;

  old_custom_prompts := CASE
    WHEN jsonb_typeof(OLD.preferences->'custom_prompts') = 'object'
      THEN OLD.preferences->'custom_prompts'
    ELSE '{}'::jsonb
  END;
  new_custom_prompts := CASE
    WHEN jsonb_typeof(NEW.preferences->'custom_prompts') = 'object'
      THEN NEW.preferences->'custom_prompts'
    ELSE '{}'::jsonb
  END;

  FOREACH path_str IN ARRAY prompt_paths LOOP
    path_arr := string_to_array(path_str, ',');
    old_val := OLD.preferences #>> path_arr;
    new_val := NEW.preferences #>> path_arr;
    IF old_val IS DISTINCT FROM new_val THEN
      INSERT INTO public.prompt_history (user_id, prompt_key, old_value, new_value)
      VALUES (NEW.user_id, array_to_string(path_arr, '.'), old_val, new_val);
    END IF;
  END LOOP;

  -- Dynamic union covers additions, edits, and removals for every feature key.
  FOR custom_key IN
    SELECT key_name
    FROM jsonb_object_keys(old_custom_prompts) AS old_keys(key_name)
    UNION
    SELECT key_name
    FROM jsonb_object_keys(new_custom_prompts) AS new_keys(key_name)
  LOOP
    old_val := OLD.preferences #>> ARRAY['custom_prompts', custom_key];
    new_val := NEW.preferences #>> ARRAY['custom_prompts', custom_key];
    IF old_val IS DISTINCT FROM new_val THEN
      INSERT INTO public.prompt_history (user_id, prompt_key, old_value, new_value)
      VALUES (NEW.user_id, 'custom_prompts.' || custom_key, old_val, new_val);
    END IF;
  END LOOP;

  -- User-created custom recaps have dynamic IDs outside the built-in paths.
  IF NEW.preferences ? 'recaps' THEN
    INSERT INTO public.prompt_history (user_id, prompt_key, old_value, new_value)
    SELECT
      NEW.user_id,
      'recaps.' || k || '.customPrompt',
      OLD.preferences #>> ARRAY['recaps', k, 'customPrompt'],
      NEW.preferences #>> ARRAY['recaps', k, 'customPrompt']
    FROM jsonb_object_keys(NEW.preferences -> 'recaps') AS k
    WHERE (NEW.preferences #> ARRAY['recaps', k] -> 'isCustom')::boolean IS TRUE
      AND (OLD.preferences #>> ARRAY['recaps', k, 'customPrompt']) IS DISTINCT FROM
          (NEW.preferences #>> ARRAY['recaps', k, 'customPrompt'])
      AND k NOT IN ('morning','evening','startup_weekly');
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: newsletter_processing_timestamps(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.newsletter_processing_timestamps() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF NEW.status='processing' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
  NEW.processing_started_at=now(); NEW.processing_finished_at=NULL;
 ELSIF NEW.status IN ('done','skipped','failed') AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
  NEW.processing_finished_at=now();
 END IF;
 RETURN NEW;
END $$;


--
-- Name: podcast_transcript_search_vec_update(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.podcast_transcript_search_vec_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.search_vec := to_tsvector('english', coalesce(NEW.transcript_text, ''));
  RETURN NEW;
END;
$$;


--
-- Name: queue_article_attachment_cleanup(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.queue_article_attachment_cleanup() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ BEGIN
  INSERT INTO public.article_attachment_cleanup(storage_path,user_id)
    VALUES(OLD.storage_path,OLD.user_id) ON CONFLICT DO NOTHING;
  RETURN OLD;
END $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: articles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.articles (
    recap_ready_at timestamp with time zone,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    feed_id uuid NOT NULL,
    user_id text NOT NULL,
    title text NOT NULL,
    excerpt text DEFAULT ''::text,
    content text DEFAULT ''::text,
    url text NOT NULL,
    image_url text,
    published_at timestamp with time zone DEFAULT now() NOT NULL,
    is_read boolean DEFAULT false NOT NULL,
    is_starred boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    content_source text DEFAULT 'feed'::text NOT NULL,
    ai_summary text,
    note_folder text,
    search_vec tsvector,
    ai_summary_attempts integer DEFAULT 0 NOT NULL,
    ai_summary_last_attempt_at timestamp with time zone,
    cluster_id uuid,
    first_marked_read_at timestamp with time zone
)
WITH (autovacuum_vacuum_scale_factor='0.01', autovacuum_vacuum_threshold='1000', autovacuum_vacuum_insert_scale_factor='0.01', autovacuum_vacuum_insert_threshold='1000', autovacuum_analyze_scale_factor='0.02', autovacuum_analyze_threshold='1000');


--
-- Name: search_articles_full(text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_articles_full(_user_id text, _query text, _limit integer DEFAULT 50) RETURNS SETOF public.articles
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


--
-- Name: source_health_article_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.source_health_article_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF NEW.is_read AND NOT OLD.is_read AND NEW.first_marked_read_at IS NULL THEN NEW.first_marked_read_at:=now(); END IF;
 RETURN NEW;
END $$;


--
-- Name: source_health_lifecycle_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.source_health_lifecycle_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE old_paused boolean; new_paused boolean; actor_name text;
BEGIN
 actor_name:=coalesce(nullif(current_setting('goodbrief.health_actor',true),''),'user_or_client');
 IF TG_OP='DELETE' THEN
  INSERT INTO source_health_events(user_id,target_id,kind,event,actor) VALUES(OLD.user_id,OLD.id,'feed','deleted',actor_name);
  DELETE FROM source_health_work WHERE user_id=OLD.user_id AND work_key='sync:'||OLD.id;
  RETURN OLD;
 END IF;
 new_paused:=coalesce(NEW.extraction_config->>'paused','false')='true';
 IF TG_OP='INSERT' THEN
  INSERT INTO source_health_work(user_id,work_key,kind,target_id) VALUES(NEW.user_id,'sync:'||NEW.id,'feed',NEW.id) ON CONFLICT DO NOTHING;
  INSERT INTO source_health_events(user_id,target_id,kind,event,actor) VALUES(NEW.user_id,NEW.id,'feed','added',actor_name);
 ELSE
  old_paused:=coalesce(OLD.extraction_config->>'paused','false')='true';
  IF new_paused IS DISTINCT FROM old_paused THEN
   INSERT INTO source_health_events(user_id,target_id,kind,event,actor) VALUES(NEW.user_id,NEW.id,'feed',CASE WHEN new_paused THEN 'stopped' ELSE 'resumed' END,actor_name);
  END IF;
  -- An actual URL/config edit permits a bounded new run; a pause alone does not.
  IF NEW.url IS DISTINCT FROM OLD.url OR (coalesce(NEW.extraction_config,'{}'::jsonb)-ARRAY['paused','expected_interval_days','last_synced_at','since_id','author','language','artwork_url','site_url']) IS DISTINCT FROM (coalesce(OLD.extraction_config,'{}'::jsonb)-ARRAY['paused','expected_interval_days','last_synced_at','since_id','author','language','artwork_url','site_url']) OR (old_paused AND NOT new_paused) THEN
   UPDATE source_health_work SET state='retrying',failures=0,next_retry_at=now(),auto_apply_at=NULL,probe_at=NULL,probe_result=NULL,version=version+1,updated_at=now()
    WHERE user_id=NEW.user_id AND work_key='sync:'||NEW.id;
  END IF;
 END IF;
 RETURN NEW;
END $$;


--
-- Name: source_health_newsletter_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.source_health_newsletter_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF NEW.status='processing' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
  UPDATE source_health_work SET last_attempt_at=now(),updated_at=now(),version=version+1
   WHERE user_id=NEW.user_id AND work_key='newsletter:'||NEW.id;
 ELSIF NEW.status='failed' AND (TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.ai_attempts IS DISTINCT FROM OLD.ai_attempts) THEN
  PERFORM source_health_record(NEW.user_id,'newsletter:'||NEW.id,'newsletter',NEW.id,false,source_health_reason(coalesce(NEW.error,'')));
  IF NEW.next_attempt_at IS NULL THEN
   UPDATE source_health_work SET state='suspended',next_retry_at=NULL,suspended_at=coalesce(suspended_at,now())
    WHERE user_id=NEW.user_id AND work_key='newsletter:'||NEW.id;
  END IF;
 ELSIF (NEW.status='done' OR NEW.status='skipped' AND NEW.article_id IS NOT NULL)
  AND (TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status)
  AND EXISTS(SELECT 1 FROM source_health_work WHERE user_id=NEW.user_id AND work_key='newsletter:'||NEW.id) THEN
  PERFORM source_health_record(NEW.user_id,'newsletter:'||NEW.id,'newsletter',NEW.id,true,'healthy');
 END IF;
 RETURN NEW;
END $$;


--
-- Name: source_health_processing_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.source_health_processing_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE k text; terminal boolean:=false; why text;
BEGIN
 k:=CASE WHEN TG_TABLE_NAME='podcast_transcripts' THEN 'podcast' ELSE 'publication' END;
 why:=source_health_reason(coalesce(NEW.error,''));
 IF k='podcast' THEN
  terminal:=NEW.status='failed' AND NEW.attempts>=4;
  IF NEW.metadata#>>'{last_processing_failure,code}' IN ('transcript_timing_invalid','transcription_input_or_output_invalid') THEN why:='format'; END IF;
 END IF;
 -- Metadata refreshes and explicit retry releases are not processing attempts.
 IF NEW.status IN ('failed','complete') AND (TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.error IS DISTINCT FROM OLD.error) THEN
  PERFORM source_health_record(NEW.user_id,k||':'||NEW.article_id,k,NEW.article_id,NEW.status='complete',why);
 END IF;
 IF terminal THEN
  WITH stopped AS (
   UPDATE source_health_work SET state='suspended',next_retry_at=NULL,
    reason=why,suspended_at=coalesce(suspended_at,now()),version=version+1,updated_at=now()
   WHERE user_id=NEW.user_id AND work_key=k||':'||NEW.article_id
    AND reason<>'superseded' AND (state='retrying' OR next_retry_at IS NOT NULL)
   RETURNING user_id,target_id,kind,reason
  ) INSERT INTO source_health_events(user_id,target_id,kind,event,actor,reason)
    SELECT user_id,target_id,kind,'suspended','system',reason FROM stopped;
 END IF;
 RETURN NEW;
END $$;


--
-- Name: source_health_reason(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.source_health_reason(message text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
 SELECT CASE
 WHEN message ~* '(ReadBudgetError|database time budget|database busy|statement timeout|Research call budget exhausted)' THEN 'temporary'
 WHEN message ~* '(exceeds.*download.*limit|response.*too large|download.*size.*limit)' THEN 'size'
 WHEN message ~* '(required.*key|missing.*key|key.*required|API_KEY_INVALID|invalid.*key|401|402|spend.?cap|billing)' THEN 'credentials'
 WHEN message ~* '(404|410|not found upstream|account not found|channel not found)' THEN 'unavailable'
 WHEN message ~* '(403|forbidden|blocked|paywall)' THEN 'access'
 WHEN message ~* '(429|quota|budget|rate.limit)' THEN 'quota'
 WHEN message ~* '(invalid.*url|invalid.*feed|parse|schema|no.*content|no.*issues|no.*episodes)' THEN 'format'
 ELSE 'temporary' END
$$;


--
-- Name: source_health_record(text, text, text, uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.source_health_record(uid text, wk text, k text, target uuid, ok boolean, why text) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE previous source_health_work; current_row source_health_work; n integer; attempt_limit integer;
  retry_time timestamptz; scheduled_story boolean:=false;
BEGIN
 INSERT INTO source_health_work(user_id,work_key,kind,target_id) VALUES(uid,wk,k,target) ON CONFLICT DO NOTHING;
 SELECT * INTO previous FROM source_health_work WHERE user_id=uid AND work_key=wk FOR UPDATE;
 n := CASE WHEN ok THEN 0 ELSE previous.failures+1 END;
 attempt_limit:=CASE WHEN k IN ('podcast','youtube') THEN 4 ELSE 6 END;
 IF k='story' AND NOT ok THEN
  SELECT r.trigger='scheduled',r.retry_at INTO scheduled_story,retry_time FROM story_runs r
    WHERE r.user_id=uid AND r.story_id=target AND r.status='error'
    ORDER BY r.finished_at DESC NULLS LAST,r.id DESC LIMIT 1;
 END IF;
 UPDATE source_health_work SET failures=n,reason=CASE WHEN ok THEN 'healthy' WHEN k='story' AND why<>'credentials' AND NOT coalesce(scheduled_story,false) THEN 'manual_review' ELSE why END,
  state=CASE WHEN ok THEN 'healthy'
    WHEN k='story' THEN CASE WHEN why='credentials' OR scheduled_story AND retry_time IS NULL THEN 'suspended' ELSE 'retrying' END
    WHEN why='credentials' OR n>=attempt_limit OR (why='unavailable' AND n>=3) THEN 'suspended' ELSE 'retrying' END,
  last_attempt_at=now(), last_success_at=CASE WHEN ok THEN now() ELSE last_success_at END,
  first_failure_at=CASE WHEN ok THEN NULL ELSE coalesce(first_failure_at,now()) END,
  next_retry_at=CASE WHEN ok THEN NULL WHEN k='story' THEN retry_time
    WHEN why='credentials' OR n>=attempt_limit OR (why='unavailable' AND n>=3) THEN NULL
    ELSE now()+make_interval(hours=>least(24,power(2,least(n,6))::integer)) END,
  suspended_at=CASE WHEN ok THEN NULL WHEN k='story' THEN CASE WHEN why='credentials' OR scheduled_story AND retry_time IS NULL THEN coalesce(suspended_at,now()) ELSE NULL END
    WHEN why='credentials' OR n>=attempt_limit OR (why='unavailable' AND n>=3) THEN coalesce(suspended_at,now()) ELSE NULL END,
  version=version+1,updated_at=now(),auto_apply_at=CASE WHEN ok OR why<>'unavailable' THEN NULL ELSE auto_apply_at END
 WHERE user_id=uid AND work_key=wk RETURNING * INTO current_row;
 INSERT INTO source_health_daily(user_id,work_key,attempts,failures) VALUES(uid,wk,1,CASE WHEN ok THEN 0 ELSE 1 END)
 ON CONFLICT(user_id,work_key,day) DO UPDATE SET attempts=source_health_daily.attempts+1,failures=source_health_daily.failures+EXCLUDED.failures;
 IF previous.state IS DISTINCT FROM current_row.state THEN
  INSERT INTO source_health_events(user_id,target_id,kind,event,actor,reason)
   VALUES(uid,target,k,CASE WHEN ok THEN 'recovered' ELSE current_row.state END,'system',current_row.reason);
 END IF;
END $$;


--
-- Name: source_health_sync_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.source_health_sync_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE uid text;
BEGIN
 IF TG_OP='UPDATE' AND NEW.last_attempt_at IS NOT DISTINCT FROM OLD.last_attempt_at THEN RETURN NEW; END IF;
 IF NEW.last_attempt_at IS NULL THEN RETURN NEW; END IF;
 SELECT user_id INTO uid FROM feeds WHERE id=NEW.feed_id;
 IF uid IS NOT NULL THEN
  PERFORM source_health_record(uid,'sync:'||NEW.feed_id,'feed',NEW.feed_id,NEW.consecutive_errors=0,source_health_reason(coalesce(NEW.last_error_msg,'')));
  IF NEW.consecutive_errors=0 THEN
   UPDATE source_health_work SET probe_requested=false,probe_at=NULL,probe_result=NULL,probe_lease_until=NULL
    WHERE user_id=uid AND work_key='sync:'||NEW.feed_id;
  END IF;
 END IF;
 RETURN NEW;
END $$;


--
-- Name: source_health_youtube_trigger(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.source_health_youtube_trigger() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF NEW.content_source='youtube' AND NEW.ai_summary_last_attempt_at IS DISTINCT FROM OLD.ai_summary_last_attempt_at THEN
  PERFORM source_health_record(NEW.user_id,'youtube:'||NEW.id,'youtube',NEW.id,NEW.ai_summary IS NOT NULL,'temporary');
 ELSIF NEW.content_source='youtube' AND NEW.ai_summary IS NOT NULL AND OLD.ai_summary IS NULL THEN
  PERFORM source_health_record(NEW.user_id,'youtube:'||NEW.id,'youtube',NEW.id,true,'healthy');
 END IF;
 RETURN NEW;
END $$;


--
-- Name: update_updated_at_column(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


--
-- Name: article_attachment_cleanup; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.article_attachment_cleanup (
    storage_path text NOT NULL,
    user_id text NOT NULL,
    not_before timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: article_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.article_attachments (
    id uuid NOT NULL,
    article_id uuid NOT NULL,
    user_id text NOT NULL,
    file_name text NOT NULL,
    mime_type text NOT NULL,
    size_bytes integer NOT NULL,
    storage_path text NOT NULL,
    extracted_text text DEFAULT ''::text NOT NULL,
    indexing_status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    search_vec tsvector GENERATED ALWAYS AS ((setweight(to_tsvector('english'::regconfig, file_name), 'A'::"char") || to_tsvector('english'::regconfig, extracted_text))) STORED,
    text_layout_version smallint DEFAULT 0 NOT NULL,
    ocr_status text DEFAULT 'none'::text NOT NULL,
    ocr_state jsonb DEFAULT '{}'::jsonb NOT NULL,
    ocr_error text,
    ocr_next_attempt_at timestamp with time zone,
    CONSTRAINT article_attachments_file_name_check CHECK (((length(file_name) >= 1) AND (length(file_name) <= 200))),
    CONSTRAINT article_attachments_indexing_status_check CHECK ((indexing_status = ANY (ARRAY['indexed'::text, 'partial'::text, 'no_text'::text, 'failed'::text]))),
    CONSTRAINT article_attachments_ocr_status_check CHECK ((ocr_status = ANY (ARRAY['none'::text, 'queued'::text, 'running'::text, 'retrying'::text, 'failed'::text, 'completed'::text, 'cancelled'::text]))),
    CONSTRAINT article_attachments_size_bytes_check CHECK (((size_bytes >= 1) AND (size_bytes <= 104857600))),
    CONSTRAINT article_attachments_text_layout_version_check CHECK ((text_layout_version = ANY (ARRAY[0, 1])))
);


--
-- Name: article_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.article_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    article_id uuid NOT NULL,
    user_id text NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: article_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.article_tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    article_id uuid NOT NULL,
    tag_id uuid NOT NULL
);


--
-- Name: crawler_data_points; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.crawler_data_points (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    feed_id uuid NOT NULL,
    user_id text NOT NULL,
    extracted_at timestamp with time zone DEFAULT now() NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    schema_snapshot jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: dataset_automations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dataset_automations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    story_id uuid NOT NULL,
    user_id text NOT NULL,
    name text NOT NULL,
    automation_type text DEFAULT 'enrichment'::text NOT NULL,
    schedule text DEFAULT 'daily'::text,
    config jsonb DEFAULT '{}'::jsonb,
    enabled boolean DEFAULT false NOT NULL,
    last_run_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: dataset_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dataset_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    dataset_id uuid NOT NULL,
    user_id text NOT NULL,
    name text NOT NULL,
    notes text DEFAULT ''::text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: dataset_fields; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dataset_fields (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    dataset_id uuid NOT NULL,
    user_id text NOT NULL,
    name text NOT NULL,
    field_type text DEFAULT 'text'::text NOT NULL,
    options jsonb DEFAULT '{}'::jsonb,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: digests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.digests (
    is_test boolean DEFAULT false NOT NULL,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    digest_type text DEFAULT 'morning'::text NOT NULL,
    content text DEFAULT ''::text NOT NULL,
    period_start timestamp with time zone NOT NULL,
    period_end timestamp with time zone NOT NULL,
    article_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    custom_prompt text,
    read_at timestamp with time zone
);


--
-- Name: entry_articles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.entry_articles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    entry_id uuid NOT NULL,
    article_id uuid NOT NULL,
    user_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: entry_values; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.entry_values (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    entry_id uuid NOT NULL,
    field_id uuid NOT NULL,
    user_id text NOT NULL,
    value jsonb DEFAULT 'null'::jsonb
);


--
-- Name: error_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.error_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    source text NOT NULL,
    function_name text,
    user_id text,
    level text DEFAULT 'error'::text NOT NULL,
    message text NOT NULL,
    details jsonb,
    is_read boolean DEFAULT false NOT NULL,
    is_critical boolean DEFAULT false NOT NULL,
    alert_sent_at timestamp with time zone
);


--
-- Name: feed_sync_status; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feed_sync_status (
    feed_id uuid NOT NULL,
    last_success_at timestamp with time zone,
    last_attempt_at timestamp with time zone,
    last_error_at timestamp with time zone,
    last_error_msg text,
    consecutive_errors integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: feeds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.feeds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    title text NOT NULL,
    url text NOT NULL,
    category text DEFAULT 'Uncategorized'::text,
    icon text DEFAULT '📡'::text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    newsletter_address text,
    feed_type text DEFAULT 'rss'::text NOT NULL,
    extraction_config jsonb DEFAULT '{}'::jsonb,
    exclude_from_all boolean DEFAULT false NOT NULL,
    feed_subtype text,
    recap_config jsonb,
    include_in_recaps boolean DEFAULT true NOT NULL,
    recap_signal_only boolean DEFAULT false NOT NULL,
    recap_prompt text,
    recap_priority text DEFAULT 'normal'::text NOT NULL,
    recap_placement text DEFAULT 'topics'::text NOT NULL,
    CONSTRAINT feeds_recap_placement_check CHECK ((recap_placement = ANY (ARRAY['topics'::text, 'research'::text]))),
    CONSTRAINT feeds_recap_priority_check CHECK ((recap_priority = ANY (ARRAY['normal'::text, 'high'::text])))
);


--
-- Name: COLUMN feeds.include_in_recaps; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.feeds.include_in_recaps IS 'Independent of exclude_from_all; controls participation in scheduled and custom recaps.';


--
-- Name: COLUMN feeds.recap_signal_only; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.feeds.recap_signal_only IS 'When true, recap generation first applies the strict high-signal classifier to this feed.';


--
-- Name: COLUMN feeds.recap_prompt; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.feeds.recap_prompt IS 'Optional user-authored source-specific focus used by high-signal filtering, topical prefiltering, and final recaps.';


--
-- Name: llm_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.llm_usage (
    id bigint NOT NULL,
    user_id text,
    feature text NOT NULL,
    model text NOT NULL,
    provider text NOT NULL,
    key_source text NOT NULL,
    prompt_tokens integer DEFAULT 0 NOT NULL,
    completion_tokens integer DEFAULT 0 NOT NULL,
    total_tokens integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    key_id text DEFAULT 'legacy'::text NOT NULL,
    audio_seconds double precision DEFAULT 0 NOT NULL
);


--
-- Name: llm_usage_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.llm_usage ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.llm_usage_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: mcp_oauth_clients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_oauth_clients (
    client_id text NOT NULL,
    client_name text NOT NULL,
    redirect_uris jsonb NOT NULL,
    token_endpoint_auth_method text DEFAULT 'none'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone
);


--
-- Name: mcp_oauth_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_oauth_codes (
    code_hash text NOT NULL,
    user_id text NOT NULL,
    client_id text NOT NULL,
    redirect_uri text NOT NULL,
    code_challenge text NOT NULL,
    scope text NOT NULL,
    resource text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    write_permissions text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT mcp_oauth_codes_write_permissions_check CHECK ((write_permissions <@ ARRAY['sources'::text, 'library'::text, 'stories'::text, 'ai_actions'::text, 'delivery'::text, 'destructive'::text, 'settings'::text]))
);


--
-- Name: COLUMN mcp_oauth_codes.write_permissions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.mcp_oauth_codes.write_permissions IS 'Explicit owner consent, copied atomically into the first token; never accepted from OAuth client token parameters.';


--
-- Name: mcp_oauth_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_oauth_requests (
    id text NOT NULL,
    client_id text NOT NULL,
    redirect_uri text NOT NULL,
    state text NOT NULL,
    code_challenge text NOT NULL,
    scope text NOT NULL,
    resource text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone
);


--
-- Name: mcp_oauth_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_oauth_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    client_id text NOT NULL,
    access_token_hash text NOT NULL,
    refresh_token_hash text NOT NULL,
    scope text NOT NULL,
    access_expires_at timestamp with time zone NOT NULL,
    refresh_expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    write_permissions text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT mcp_oauth_tokens_write_permissions_check CHECK ((write_permissions <@ ARRAY['sources'::text, 'library'::text, 'stories'::text, 'ai_actions'::text, 'delivery'::text, 'destructive'::text, 'settings'::text]))
);


--
-- Name: COLUMN mcp_oauth_tokens.write_permissions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.mcp_oauth_tokens.write_permissions IS 'Per-client GoodBrief write categories. Empty means read-only; API keys and admin/preferences are never exposed.';


--
-- Name: mcp_usage; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_usage (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    token_id uuid,
    tool_name text NOT NULL,
    status text NOT NULL,
    result_count integer DEFAULT 0 NOT NULL,
    duration_ms integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    write_permission text,
    target_id text,
    CONSTRAINT mcp_usage_write_permission_check CHECK (((write_permission IS NULL) OR (write_permission = ANY (ARRAY['sources'::text, 'library'::text, 'stories'::text, 'ai_actions'::text, 'delivery'::text, 'destructive'::text, 'settings'::text]))))
);


--
-- Name: COLUMN mcp_usage.target_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.mcp_usage.target_id IS 'Owned resource ID supplied to or created by a tool call; no arguments or returned content are logged.';


--
-- Name: mcp_user_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.mcp_user_settings (
    user_id text NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: newsletter_raw_emails; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.newsletter_raw_emails (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    feed_id uuid NOT NULL,
    article_id uuid,
    user_id text NOT NULL,
    subject text,
    html_body text,
    text_body text,
    email_date timestamp with time zone,
    status text DEFAULT 'pending'::text NOT NULL,
    error text,
    listing_count integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    message_id text,
    headers jsonb,
    from_email text,
    resend_email_id text,
    ai_attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone,
    processing_started_at timestamp with time zone,
    processing_finished_at timestamp with time zone
);


--
-- Name: podcast_transcripts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.podcast_transcripts (
    article_id uuid NOT NULL,
    feed_id uuid NOT NULL,
    user_id text NOT NULL,
    episode_guid text,
    audio_url text NOT NULL,
    audio_mime_type text,
    audio_file_size bigint,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    processing_started_at timestamp with time zone,
    completed_at timestamp with time zone,
    error text,
    stt_provider text,
    stt_model text,
    language text,
    duration_seconds double precision,
    transcript_text text,
    words jsonb DEFAULT '[]'::jsonb NOT NULL,
    turns jsonb DEFAULT '[]'::jsonb NOT NULL,
    speaker_map jsonb DEFAULT '[]'::jsonb NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    search_vec tsvector,
    CONSTRAINT podcast_transcripts_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'transcribing'::text, 'mapping'::text, 'summarizing'::text, 'complete'::text, 'failed'::text])))
);


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    display_name text,
    preferences jsonb DEFAULT '{}'::jsonb,
    recap_generation_state jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    podcast_feed_token text,
    approved boolean DEFAULT false NOT NULL,
    approval_email_sent boolean DEFAULT false NOT NULL,
    signup_rejected_at timestamp with time zone,
    rejection_email_sent_at timestamp with time zone,
    approval_token_digest text CHECK (approval_token_digest ~ '^[0-9a-f]{64}$'),
    approval_expires_at timestamp with time zone,
    approval_mail_attempt jsonb,
    approval_mail_retry_at timestamp with time zone
);


--
-- Name: prompt_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.prompt_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    prompt_key text NOT NULL,
    old_value text,
    new_value text,
    changed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: publication_issues; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.publication_issues (
    article_id uuid NOT NULL,
    user_id text NOT NULL,
    feed_id uuid NOT NULL,
    source_url text NOT NULL,
    storage_path text NOT NULL,
    file_name text NOT NULL,
    mime_type text DEFAULT 'application/pdf'::text NOT NULL,
    size_bytes bigint DEFAULT 0 NOT NULL,
    page_count integer,
    issue_number text,
    cover_image_url text,
    status text DEFAULT 'pending'::text NOT NULL,
    summary_json jsonb,
    error text,
    processed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT publication_issues_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'extracting'::text, 'summarizing'::text, 'complete'::text, 'failed'::text])))
);


--
-- Name: source_health_admin_schedule; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.source_health_admin_schedule (
    singleton boolean DEFAULT true NOT NULL,
    next_report_at timestamp with time zone DEFAULT (now() + '3 mons'::interval) NOT NULL,
    CONSTRAINT source_health_admin_schedule_singleton_check CHECK (singleton)
);


--
-- Name: source_health_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.source_health_daily (
    user_id text NOT NULL,
    work_key text NOT NULL,
    day date DEFAULT ((now() AT TIME ZONE 'UTC'::text))::date NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    failures integer DEFAULT 0 NOT NULL
);


--
-- Name: source_health_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.source_health_events (
    id bigint NOT NULL,
    user_id text NOT NULL,
    target_id uuid,
    kind text NOT NULL,
    event text NOT NULL,
    actor text NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: source_health_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.source_health_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: source_health_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.source_health_events_id_seq OWNED BY public.source_health_events.id;


--
-- Name: source_health_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.source_health_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    period_end date NOT NULL,
    snapshot jsonb NOT NULL,
    report_kind text DEFAULT 'source'::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    lease_until timestamp with time zone,
    first_send_at timestamp with time zone,
    sent_at timestamp with time zone,
    provider_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT source_health_reports_report_kind_check CHECK ((report_kind = ANY (ARRAY['source'::text, 'system'::text]))),
    CONSTRAINT source_health_reports_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sending'::text, 'sent'::text, 'failed'::text, 'uncertain'::text])))
);


--
-- Name: source_health_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.source_health_settings (
    user_id text NOT NULL,
    cadence text DEFAULT 'quarterly'::text NOT NULL,
    auto_apply boolean DEFAULT true NOT NULL,
    next_report_at timestamp with time zone DEFAULT (now() + '3 mons'::interval) NOT NULL,
    last_report_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT source_health_settings_cadence_check CHECK ((cadence = ANY (ARRAY['weekly'::text, 'monthly'::text, 'quarterly'::text])))
);


--
-- Name: source_health_work; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.source_health_work (
    user_id text NOT NULL,
    work_key text NOT NULL,
    kind text NOT NULL,
    target_id uuid,
    state text DEFAULT 'healthy'::text NOT NULL,
    reason text DEFAULT 'unknown'::text NOT NULL,
    failures integer DEFAULT 0 NOT NULL,
    first_failure_at timestamp with time zone,
    last_attempt_at timestamp with time zone,
    last_success_at timestamp with time zone,
    next_retry_at timestamp with time zone,
    suspended_at timestamp with time zone,
    version integer DEFAULT 0 NOT NULL,
    keep_until timestamp with time zone,
    probe_at timestamp with time zone,
    probe_result text,
    probe_requested boolean DEFAULT false NOT NULL,
    probe_lease_until timestamp with time zone,
    auto_apply_at timestamp with time zone,
    auto_applied_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT source_health_work_state_check CHECK ((state = ANY (ARRAY['healthy'::text, 'retrying'::text, 'suspended'::text])))
);


--
-- Name: stories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text,
    icon text DEFAULT '📊'::text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    auto_enrich_schedule text,
    last_enriched_at timestamp with time zone,
    summary text DEFAULT ''::text,
    archived boolean DEFAULT false NOT NULL,
    summary_updated_at timestamp with time zone,
    story_type text DEFAULT 'narrative'::text NOT NULL,
    metric_config jsonb,
    research_config jsonb DEFAULT '{"sources": "library", "publish_updates": true}'::jsonb NOT NULL,
    schedule_start_at timestamp with time zone DEFAULT now() NOT NULL,
    config_version integer DEFAULT 1 NOT NULL,
    research_state jsonb DEFAULT '{}'::jsonb NOT NULL,
    update_feed_id uuid
);


--
-- Name: story_articles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.story_articles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    story_id uuid NOT NULL,
    article_id uuid NOT NULL,
    user_id text NOT NULL,
    notes text DEFAULT ''::text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: story_chat_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.story_chat_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    story_id uuid NOT NULL,
    user_id text NOT NULL,
    role text NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT story_chat_messages_role_check CHECK ((role = ANY (ARRAY['user'::text, 'assistant'::text])))
);


--
-- Name: story_clusters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.story_clusters (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    title text NOT NULL,
    importance smallint NOT NULL,
    computed_at timestamp with time zone DEFAULT now() NOT NULL,
    category text
);


--
-- Name: story_config_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.story_config_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    story_id uuid NOT NULL,
    user_id text NOT NULL,
    version integer NOT NULL,
    configuration jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: story_metric_values; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.story_metric_values (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    story_id uuid NOT NULL,
    user_id text NOT NULL,
    value numeric NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    source_label text,
    source_url text,
    notes text,
    is_ai_sourced boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    dimension text,
    dataset_key text DEFAULT 'main'::text NOT NULL,
    observation_status text DEFAULT 'unknown'::text NOT NULL,
    revision_history jsonb DEFAULT '[]'::jsonb NOT NULL
);


--
-- Name: story_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.story_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    story_id uuid NOT NULL,
    user_id text NOT NULL,
    run_key text NOT NULL,
    config_version integer NOT NULL,
    trigger text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    attempt integer DEFAULT 0 NOT NULL,
    retry_at timestamp with time zone,
    lease_until timestamp with time zone,
    lease_token uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    article_id uuid,
    result jsonb DEFAULT '{}'::jsonb NOT NULL,
    error_code text,
    checkpoint jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT story_runs_checkpoint_check CHECK ((octet_length((checkpoint)::text) <= 4194304)),
    CONSTRAINT story_runs_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'published'::text, 'quiet'::text, 'updated'::text, 'error'::text, 'cancelled'::text]))),
    CONSTRAINT story_runs_trigger_check CHECK ((trigger = ANY (ARRAY['manual'::text, 'scheduled'::text])))
);


--
-- Name: story_summary_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.story_summary_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    story_id uuid NOT NULL,
    user_id text NOT NULL,
    summary text DEFAULT ''::text NOT NULL,
    change_description text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    name text NOT NULL,
    color text DEFAULT 'hsl(175, 50%, 38%)'::text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_roles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id text NOT NULL,
    role public.app_role NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: water_temp_cache; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.water_temp_cache (
    cache_key text NOT NULL,
    data jsonb NOT NULL,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: source_health_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_events ALTER COLUMN id SET DEFAULT nextval('public.source_health_events_id_seq'::regclass);


--
-- Name: article_attachment_cleanup article_attachment_cleanup_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_attachment_cleanup
    ADD CONSTRAINT article_attachment_cleanup_pkey PRIMARY KEY (storage_path);


--
-- Name: article_attachments article_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_attachments
    ADD CONSTRAINT article_attachments_pkey PRIMARY KEY (id);


--
-- Name: article_attachments article_attachments_storage_path_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_attachments
    ADD CONSTRAINT article_attachments_storage_path_key UNIQUE (storage_path);


--
-- Name: article_comments article_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_comments
    ADD CONSTRAINT article_comments_pkey PRIMARY KEY (id);


--
-- Name: article_tags article_tags_article_id_tag_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_tags
    ADD CONSTRAINT article_tags_article_id_tag_id_key UNIQUE (article_id, tag_id);


--
-- Name: article_tags article_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_tags
    ADD CONSTRAINT article_tags_pkey PRIMARY KEY (id);


--
-- Name: articles articles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_pkey PRIMARY KEY (id);


--
-- Name: articles articles_user_id_url_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_user_id_url_key UNIQUE (user_id, url);


--
-- Name: crawler_data_points crawler_data_points_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.crawler_data_points
    ADD CONSTRAINT crawler_data_points_pkey PRIMARY KEY (id);


--
-- Name: story_articles dataset_articles_dataset_id_article_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_articles
    ADD CONSTRAINT dataset_articles_dataset_id_article_id_key UNIQUE (story_id, article_id);


--
-- Name: story_articles dataset_articles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_articles
    ADD CONSTRAINT dataset_articles_pkey PRIMARY KEY (id);


--
-- Name: dataset_automations dataset_automations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dataset_automations
    ADD CONSTRAINT dataset_automations_pkey PRIMARY KEY (id);


--
-- Name: dataset_entries dataset_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dataset_entries
    ADD CONSTRAINT dataset_entries_pkey PRIMARY KEY (id);


--
-- Name: dataset_fields dataset_fields_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dataset_fields
    ADD CONSTRAINT dataset_fields_pkey PRIMARY KEY (id);


--
-- Name: stories datasets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stories
    ADD CONSTRAINT datasets_pkey PRIMARY KEY (id);


--
-- Name: digests digests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.digests
    ADD CONSTRAINT digests_pkey PRIMARY KEY (id);


--
-- Name: entry_articles entry_articles_entry_id_article_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry_articles
    ADD CONSTRAINT entry_articles_entry_id_article_id_key UNIQUE (entry_id, article_id);


--
-- Name: entry_articles entry_articles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry_articles
    ADD CONSTRAINT entry_articles_pkey PRIMARY KEY (id);


--
-- Name: entry_values entry_values_entry_id_field_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry_values
    ADD CONSTRAINT entry_values_entry_id_field_id_key UNIQUE (entry_id, field_id);


--
-- Name: entry_values entry_values_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry_values
    ADD CONSTRAINT entry_values_pkey PRIMARY KEY (id);


--
-- Name: error_logs error_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.error_logs
    ADD CONSTRAINT error_logs_pkey PRIMARY KEY (id);


--
-- Name: feed_sync_status feed_sync_status_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feed_sync_status
    ADD CONSTRAINT feed_sync_status_pkey PRIMARY KEY (feed_id);


--
-- Name: feeds feeds_newsletter_address_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feeds
    ADD CONSTRAINT feeds_newsletter_address_key UNIQUE (newsletter_address);


--
-- Name: feeds feeds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feeds
    ADD CONSTRAINT feeds_pkey PRIMARY KEY (id);


--
-- Name: feeds feeds_user_url_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feeds
    ADD CONSTRAINT feeds_user_url_unique UNIQUE (user_id, url);


--
-- Name: llm_usage llm_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_usage
    ADD CONSTRAINT llm_usage_pkey PRIMARY KEY (id);


--
-- Name: mcp_oauth_clients mcp_oauth_clients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_clients
    ADD CONSTRAINT mcp_oauth_clients_pkey PRIMARY KEY (client_id);


--
-- Name: mcp_oauth_codes mcp_oauth_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_pkey PRIMARY KEY (code_hash);


--
-- Name: mcp_oauth_requests mcp_oauth_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_requests
    ADD CONSTRAINT mcp_oauth_requests_pkey PRIMARY KEY (id);


--
-- Name: mcp_oauth_tokens mcp_oauth_tokens_access_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_tokens
    ADD CONSTRAINT mcp_oauth_tokens_access_token_hash_key UNIQUE (access_token_hash);


--
-- Name: mcp_oauth_tokens mcp_oauth_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_tokens
    ADD CONSTRAINT mcp_oauth_tokens_pkey PRIMARY KEY (id);


--
-- Name: mcp_oauth_tokens mcp_oauth_tokens_refresh_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_tokens
    ADD CONSTRAINT mcp_oauth_tokens_refresh_token_hash_key UNIQUE (refresh_token_hash);


--
-- Name: mcp_usage mcp_usage_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_usage
    ADD CONSTRAINT mcp_usage_pkey PRIMARY KEY (id);


--
-- Name: mcp_user_settings mcp_user_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_user_settings
    ADD CONSTRAINT mcp_user_settings_pkey PRIMARY KEY (user_id);


--
-- Name: newsletter_raw_emails newsletter_raw_emails_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_raw_emails
    ADD CONSTRAINT newsletter_raw_emails_pkey PRIMARY KEY (id);


--
-- Name: podcast_transcripts podcast_transcripts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.podcast_transcripts
    ADD CONSTRAINT podcast_transcripts_pkey PRIMARY KEY (article_id);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_podcast_feed_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_podcast_feed_token_key UNIQUE (podcast_feed_token);


--
-- Name: profiles profiles_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_user_id_key UNIQUE (user_id);


--
-- Name: prompt_history prompt_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prompt_history
    ADD CONSTRAINT prompt_history_pkey PRIMARY KEY (id);


--
-- Name: publication_issues publication_issues_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.publication_issues
    ADD CONSTRAINT publication_issues_pkey PRIMARY KEY (article_id);


--
-- Name: publication_issues publication_issues_user_id_source_url_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.publication_issues
    ADD CONSTRAINT publication_issues_user_id_source_url_key UNIQUE (user_id, source_url);


--
-- Name: source_health_admin_schedule source_health_admin_schedule_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_admin_schedule
    ADD CONSTRAINT source_health_admin_schedule_pkey PRIMARY KEY (singleton);


--
-- Name: source_health_daily source_health_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_daily
    ADD CONSTRAINT source_health_daily_pkey PRIMARY KEY (user_id, work_key, day);


--
-- Name: source_health_events source_health_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_events
    ADD CONSTRAINT source_health_events_pkey PRIMARY KEY (id);


--
-- Name: source_health_reports source_health_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_reports
    ADD CONSTRAINT source_health_reports_pkey PRIMARY KEY (id);


--
-- Name: source_health_reports source_health_reports_user_id_period_end_report_kind_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_reports
    ADD CONSTRAINT source_health_reports_user_id_period_end_report_kind_key UNIQUE (user_id, period_end, report_kind);


--
-- Name: source_health_settings source_health_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_settings
    ADD CONSTRAINT source_health_settings_pkey PRIMARY KEY (user_id);


--
-- Name: source_health_work source_health_work_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_work
    ADD CONSTRAINT source_health_work_pkey PRIMARY KEY (user_id, work_key);


--
-- Name: story_chat_messages story_chat_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_chat_messages
    ADD CONSTRAINT story_chat_messages_pkey PRIMARY KEY (id);


--
-- Name: story_clusters story_clusters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_clusters
    ADD CONSTRAINT story_clusters_pkey PRIMARY KEY (id);


--
-- Name: story_config_history story_config_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_config_history
    ADD CONSTRAINT story_config_history_pkey PRIMARY KEY (id);


--
-- Name: story_config_history story_config_history_story_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_config_history
    ADD CONSTRAINT story_config_history_story_id_version_key UNIQUE (story_id, version);


--
-- Name: story_metric_values story_metric_values_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_metric_values
    ADD CONSTRAINT story_metric_values_pkey PRIMARY KEY (id);


--
-- Name: story_runs story_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_runs
    ADD CONSTRAINT story_runs_pkey PRIMARY KEY (id);


--
-- Name: story_runs story_runs_story_id_run_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_runs
    ADD CONSTRAINT story_runs_story_id_run_key_key UNIQUE (story_id, run_key);


--
-- Name: story_summary_history story_summary_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_summary_history
    ADD CONSTRAINT story_summary_history_pkey PRIMARY KEY (id);


--
-- Name: tags tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_pkey PRIMARY KEY (id);


--
-- Name: tags tags_user_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_user_id_name_key UNIQUE (user_id, name);


--
-- Name: user_roles user_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_pkey PRIMARY KEY (id);


--
-- Name: user_roles user_roles_user_id_role_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_user_id_role_key UNIQUE (user_id, role);


--
-- Name: water_temp_cache water_temp_cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.water_temp_cache
    ADD CONSTRAINT water_temp_cache_pkey PRIMARY KEY (cache_key);


--
-- Name: article_attachments_ocr_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX article_attachments_ocr_pending ON public.article_attachments USING btree (ocr_next_attempt_at, id) WHERE (ocr_status = ANY (ARRAY['queued'::text, 'running'::text, 'retrying'::text]));


--
-- Name: article_comments_ai_search_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX article_comments_ai_search_idx ON public.article_comments USING gin (to_tsvector('english'::regconfig, COALESCE((public.article_chat_payload(content) ->> 'text'::text), ''::text)));


--
-- Name: articles_cluster_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX articles_cluster_idx ON public.articles USING btree (cluster_id) WHERE (cluster_id IS NOT NULL);


--
-- Name: articles_first_read_health_stats; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX articles_first_read_health_stats ON public.articles USING btree (first_marked_read_at, user_id) WHERE (first_marked_read_at IS NOT NULL);


--
-- Name: articles_owner_arrival_health_stats; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX articles_owner_arrival_health_stats ON public.articles USING btree (user_id, created_at) INCLUDE (is_read, is_starred);


--
-- Name: articles_owner_feed_arrival_health; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX articles_owner_feed_arrival_health ON public.articles USING btree (user_id, feed_id, created_at DESC, id DESC);


--
-- Name: idx_article_attachments_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_article_attachments_owner ON public.article_attachments USING btree (user_id, article_id, created_at, id);


--
-- Name: idx_article_attachments_search; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_article_attachments_search ON public.article_attachments USING gin (search_vec);


--
-- Name: idx_article_comments_article_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_article_comments_article_id ON public.article_comments USING btree (article_id);


--
-- Name: idx_article_tags_article_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_article_tags_article_id ON public.article_tags USING btree (article_id);


--
-- Name: idx_article_tags_tag_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_article_tags_tag_id ON public.article_tags USING btree (tag_id);


--
-- Name: idx_articles_feed_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_feed_id ON public.articles USING btree (feed_id);


--
-- Name: idx_articles_feed_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_feed_page ON public.articles USING btree (user_id, feed_id, published_at DESC, id DESC);


--
-- Name: idx_articles_feed_published; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_feed_published ON public.articles USING btree (feed_id, published_at DESC);


--
-- Name: idx_articles_mcp_identity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_mcp_identity ON public.articles USING btree (id) INCLUDE (user_id, feed_id);


--
-- Name: idx_articles_mcp_published; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_mcp_published ON public.articles USING btree (user_id, published_at DESC NULLS LAST, id DESC) INCLUDE (feed_id);


--
-- Name: idx_articles_mcp_saved; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_mcp_saved ON public.articles USING btree (user_id, created_at DESC NULLS LAST, id DESC) INCLUDE (feed_id);

CREATE INDEX articles_owner_recap_ready ON public.articles USING btree (user_id, recap_ready_at, id) WHERE (recap_ready_at IS NOT NULL);


--
-- Name: idx_articles_published_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_published_at ON public.articles USING btree (published_at DESC);


--
-- Name: idx_articles_search_vec; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_search_vec ON public.articles USING gin (search_vec);


--
-- Name: idx_articles_starred; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_starred ON public.articles USING btree (published_at DESC) WHERE (is_starred = true);


--
-- Name: idx_articles_unread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_unread ON public.articles USING btree (published_at DESC) WHERE (is_read = false);


--
-- Name: idx_articles_user_feed_published; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_user_feed_published ON public.articles USING btree (user_id, feed_id, published_at DESC);


--
-- Name: idx_articles_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_user_id ON public.articles USING btree (user_id);


--
-- Name: idx_articles_user_published; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_user_published ON public.articles USING btree (user_id, published_at DESC);


--
-- Name: idx_articles_user_starred; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_user_starred ON public.articles USING btree (user_id, published_at DESC) WHERE (is_starred = true);


--
-- Name: idx_articles_user_unread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_articles_user_unread ON public.articles USING btree (user_id, published_at DESC) WHERE (is_read = false);


--
-- Name: idx_crawler_data_points_extracted_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crawler_data_points_extracted_at ON public.crawler_data_points USING btree (extracted_at DESC);


--
-- Name: idx_crawler_data_points_feed_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crawler_data_points_feed_id ON public.crawler_data_points USING btree (feed_id);


--
-- Name: idx_dataset_automations_dataset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dataset_automations_dataset ON public.dataset_automations USING btree (story_id);


--
-- Name: idx_dataset_entries_dataset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dataset_entries_dataset ON public.dataset_entries USING btree (dataset_id);


--
-- Name: idx_dataset_fields_dataset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dataset_fields_dataset ON public.dataset_fields USING btree (dataset_id);


--
-- Name: idx_digests_user_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_digests_user_created ON public.digests USING btree (user_id, created_at DESC);


--
-- Name: idx_entry_articles_entry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_entry_articles_entry ON public.entry_articles USING btree (entry_id);


--
-- Name: idx_entry_values_entry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_entry_values_entry ON public.entry_values USING btree (entry_id);


--
-- Name: idx_error_logs_critical; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_error_logs_critical ON public.error_logs USING btree (created_at DESC) WHERE is_critical;


--
-- Name: idx_mcp_codes_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_codes_expiry ON public.mcp_oauth_codes USING btree (expires_at);


--
-- Name: idx_mcp_requests_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_requests_expiry ON public.mcp_oauth_requests USING btree (expires_at);


--
-- Name: idx_mcp_search_article_note; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_article_note ON public.article_comments USING gin (to_tsvector('simple'::regconfig, COALESCE(content, ''::text)));


--
-- Name: idx_mcp_search_cluster; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_cluster ON public.story_clusters USING gin (to_tsvector('simple'::regconfig, ((COALESCE(title, ''::text) || ' '::text) || COALESCE(category, ''::text))));


--
-- Name: idx_mcp_search_entry_value; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_entry_value ON public.entry_values USING gin (to_tsvector('simple'::regconfig, COALESCE((value)::text, ''::text)));


--
-- Name: idx_mcp_search_newsletter; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_newsletter ON public.newsletter_raw_emails USING gin (to_tsvector('simple'::regconfig, ((COALESCE(subject, ''::text) || ' '::text) || COALESCE(COALESCE(NULLIF(text_body, ''::text), regexp_replace(COALESCE(html_body, ''::text), '<[^>]+>'::text, ' '::text, 'g'::text)), ''::text))));


--
-- Name: idx_mcp_search_prompt_revision; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_prompt_revision ON public.prompt_history USING gin (to_tsvector('simple'::regconfig, ((((COALESCE(prompt_key, ''::text) || ' '::text) || COALESCE(old_value, ''::text)) || ' '::text) || COALESCE(new_value, ''::text))));


--
-- Name: idx_mcp_search_publication_issue; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_publication_issue ON public.publication_issues USING gin (to_tsvector('simple'::regconfig, ((((COALESCE(file_name, ''::text) || ' '::text) || COALESCE(issue_number, ''::text)) || ' '::text) || COALESCE((summary_json)::text, ''::text))));


--
-- Name: idx_mcp_search_recap; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_recap ON public.digests USING gin (to_tsvector('simple'::regconfig, COALESCE(content, ''::text)));


--
-- Name: idx_mcp_search_source_snapshot; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_source_snapshot ON public.crawler_data_points USING gin (to_tsvector('simple'::regconfig, COALESCE((data)::text, ''::text)));


CREATE INDEX idx_stories_owner_id ON public.stories (user_id, id);

--
-- Name: idx_mcp_search_story; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_story ON public.stories USING gin (to_tsvector('simple'::regconfig, ((((COALESCE(name, ''::text) || ' '::text) || COALESCE(description, ''::text)) || ' '::text) || COALESCE(summary, ''::text))));


--
-- Name: idx_mcp_search_story_automation; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_story_automation ON public.dataset_automations USING gin (to_tsvector('simple'::regconfig, ((COALESCE(name, ''::text) || ' '::text) || COALESCE(automation_type, ''::text))));


--
-- Name: idx_mcp_search_story_chat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_story_chat ON public.story_chat_messages USING gin (to_tsvector('simple'::regconfig, COALESCE(content, ''::text)));


--
-- Name: idx_mcp_search_story_configuration; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_story_configuration ON public.story_config_history USING gin (to_tsvector('simple'::regconfig, COALESCE((configuration)::text, ''::text)));


--
-- Name: idx_mcp_search_story_entry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_story_entry ON public.dataset_entries USING gin (to_tsvector('simple'::regconfig, ((COALESCE(name, ''::text) || ' '::text) || COALESCE(notes, ''::text))));


--
-- Name: idx_mcp_search_story_field; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_story_field ON public.dataset_fields USING gin (to_tsvector('simple'::regconfig, ((COALESCE(name, ''::text) || ' '::text) || COALESCE((options)::text, ''::text))));


--
-- Name: idx_mcp_search_story_metric; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_story_metric ON public.story_metric_values USING gin (to_tsvector('simple'::regconfig, ((((((COALESCE(source_label, ''::text) || ' '::text) || COALESCE(notes, ''::text)) || ' '::text) || COALESCE(dimension, ''::text)) || ' '::text) || COALESCE((value)::text, ''::text))));


--
-- Name: idx_mcp_search_story_revision; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_story_revision ON public.story_summary_history USING gin (to_tsvector('simple'::regconfig, ((COALESCE(summary, ''::text) || ' '::text) || COALESCE(change_description, ''::text))));


--
-- Name: idx_mcp_search_story_run; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_search_story_run ON public.story_runs USING gin (to_tsvector('simple'::regconfig, COALESCE((result)::text, ''::text)));


--
-- Name: idx_mcp_tokens_user_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_tokens_user_active ON public.mcp_oauth_tokens USING btree (user_id, revoked_at, refresh_expires_at DESC);


--
-- Name: idx_mcp_usage_user_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mcp_usage_user_created ON public.mcp_usage USING btree (user_id, created_at DESC);


--
-- Name: idx_newsletter_raw_emails_article_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_newsletter_raw_emails_article_id ON public.newsletter_raw_emails USING btree (article_id);


--
-- Name: idx_nre_email_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nre_email_date ON public.newsletter_raw_emails USING btree (feed_id, email_date);


--
-- Name: idx_nre_feed_email_date_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_nre_feed_email_date_uniq ON public.newsletter_raw_emails USING btree (feed_id, email_date);


--
-- Name: idx_nre_feed_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nre_feed_status ON public.newsletter_raw_emails USING btree (feed_id, status);


--
-- Name: idx_nre_message_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_nre_message_id ON public.newsletter_raw_emails USING btree (feed_id, message_id) WHERE (message_id IS NOT NULL);


--
-- Name: idx_nre_resend_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nre_resend_id ON public.newsletter_raw_emails USING btree (resend_email_id) WHERE (resend_email_id IS NOT NULL);


--
-- Name: idx_nre_retry_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nre_retry_due ON public.newsletter_raw_emails USING btree (next_attempt_at) WHERE ((status = 'failed'::text) AND (next_attempt_at IS NOT NULL));


--
-- Name: idx_nre_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nre_user_id ON public.newsletter_raw_emails USING btree (user_id);


--
-- Name: idx_profiles_approval_token_digest; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_profiles_approval_token_digest ON public.profiles USING btree (approval_token_digest) WHERE (approval_token_digest IS NOT NULL);


--
-- Name: idx_profiles_pending_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_profiles_pending_expiry ON public.profiles USING btree (created_at) WHERE (approved = false);


--
-- Name: idx_profiles_podcast_token; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_profiles_podcast_token ON public.profiles USING btree (podcast_feed_token) WHERE (podcast_feed_token IS NOT NULL);


--
-- Name: idx_prompt_history_user_key_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_prompt_history_user_key_time ON public.prompt_history USING btree (user_id, prompt_key, changed_at DESC);


--
-- Name: idx_source_health_summarized_media; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_source_health_summarized_media ON public.articles USING btree (user_id, feed_id) WHERE ((content_source = ANY (ARRAY['podcast'::text, 'youtube'::text, 'publication'::text])) AND (ai_summary IS NOT NULL));


--
-- Name: idx_story_chat_messages_story_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_story_chat_messages_story_id ON public.story_chat_messages USING btree (story_id);


--
-- Name: idx_story_chat_messages_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_story_chat_messages_user_id ON public.story_chat_messages USING btree (user_id);


--
-- Name: idx_story_metric_values_recorded_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_story_metric_values_recorded_at ON public.story_metric_values USING btree (recorded_at);


--
-- Name: idx_story_metric_values_story_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_story_metric_values_story_id ON public.story_metric_values USING btree (story_id);


--
-- Name: idx_story_summary_history_story_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_story_summary_history_story_id ON public.story_summary_history USING btree (story_id);


--
-- Name: llm_usage_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_usage_created_idx ON public.llm_usage USING btree (created_at);


--
-- Name: llm_usage_user_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_usage_user_created_idx ON public.llm_usage USING btree (user_id, created_at);


--
-- Name: podcast_transcripts_feed_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX podcast_transcripts_feed_created_idx ON public.podcast_transcripts USING btree (feed_id, created_at DESC);


--
-- Name: podcast_transcripts_search_vec_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX podcast_transcripts_search_vec_idx ON public.podcast_transcripts USING gin (search_vec);


--
-- Name: podcast_transcripts_user_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX podcast_transcripts_user_status_idx ON public.podcast_transcripts USING btree (user_id, status, updated_at DESC);


--
-- Name: publication_issues_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX publication_issues_status_idx ON public.publication_issues USING btree (status, updated_at);


--
-- Name: publication_issues_user_feed_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX publication_issues_user_feed_idx ON public.publication_issues USING btree (user_id, feed_id, created_at DESC);


--
-- Name: source_health_events_owner_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX source_health_events_owner_time ON public.source_health_events USING btree (user_id, created_at DESC, id DESC);


--
-- Name: source_health_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX source_health_pending ON public.source_health_work USING btree (probe_requested, updated_at) WHERE probe_requested;


--
-- Name: story_clusters_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX story_clusters_user_idx ON public.story_clusters USING btree (user_id, importance DESC);


--
-- Name: story_config_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX story_config_page ON public.story_config_history USING btree (user_id, story_id, created_at DESC, id DESC);


--
-- Name: story_metric_dataset_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX story_metric_dataset_date_idx ON public.story_metric_values USING btree (story_id, dataset_key, dimension, recorded_at);


--
-- Name: story_runs_all_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX story_runs_all_page ON public.story_runs USING btree (user_id, created_at DESC, id DESC);


--
-- Name: story_runs_owner_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX story_runs_owner_page ON public.story_runs USING btree (user_id, story_id, created_at DESC, id DESC);


--
-- Name: story_runs_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX story_runs_pending ON public.story_runs USING btree (status, retry_at, lease_until) WHERE (status = ANY (ARRAY['queued'::text, 'running'::text, 'error'::text]));


--
-- Name: story_runs_updates_page; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX story_runs_updates_page ON public.story_runs USING btree (user_id, created_at DESC, id DESC) WHERE (article_id IS NOT NULL);


--
-- Name: newsletter_raw_emails newsletter_processing_timestamps; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER newsletter_processing_timestamps BEFORE INSERT OR UPDATE ON public.newsletter_raw_emails FOR EACH ROW EXECUTE FUNCTION public.newsletter_processing_timestamps();


--
-- Name: feeds source_health_lifecycle; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER source_health_lifecycle AFTER INSERT OR DELETE OR UPDATE ON public.feeds FOR EACH ROW EXECUTE FUNCTION public.source_health_lifecycle_trigger();


--
-- Name: newsletter_raw_emails source_health_newsletter; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER source_health_newsletter AFTER INSERT OR UPDATE ON public.newsletter_raw_emails FOR EACH ROW EXECUTE FUNCTION public.source_health_newsletter_trigger();


--
-- Name: podcast_transcripts source_health_processing; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER source_health_processing AFTER INSERT OR UPDATE ON public.podcast_transcripts FOR EACH ROW EXECUTE FUNCTION public.source_health_processing_trigger();


--
-- Name: publication_issues source_health_processing; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER source_health_processing AFTER INSERT OR UPDATE ON public.publication_issues FOR EACH ROW EXECUTE FUNCTION public.source_health_processing_trigger();


--
-- Name: articles source_health_read; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER source_health_read BEFORE UPDATE OF is_read ON public.articles FOR EACH ROW EXECUTE FUNCTION public.source_health_article_trigger();


--
-- Name: feed_sync_status source_health_sync; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER source_health_sync AFTER INSERT OR UPDATE ON public.feed_sync_status FOR EACH ROW EXECUTE FUNCTION public.source_health_sync_trigger();


--
-- Name: articles source_health_youtube; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER source_health_youtube AFTER UPDATE OF ai_summary, ai_summary_last_attempt_at ON public.articles FOR EACH ROW EXECUTE FUNCTION public.source_health_youtube_trigger();


--
-- Name: article_attachments trg_article_attachment_cleanup; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_article_attachment_cleanup AFTER DELETE ON public.article_attachments FOR EACH ROW EXECUTE FUNCTION public.queue_article_attachment_cleanup();


--
-- Name: articles trg_articles_search_vec; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_articles_search_vec BEFORE INSERT OR UPDATE OF title, excerpt, content, ai_summary ON public.articles FOR EACH ROW EXECUTE FUNCTION public.articles_search_vec_update();


--
-- Name: profiles trg_log_prompt_changes; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_log_prompt_changes AFTER UPDATE OF preferences ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.log_prompt_changes();


--
-- Name: podcast_transcripts trg_podcast_transcript_search_vec; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_podcast_transcript_search_vec BEFORE INSERT OR UPDATE OF transcript_text ON public.podcast_transcripts FOR EACH ROW EXECUTE FUNCTION public.podcast_transcript_search_vec_update();


--
-- Name: article_comments update_article_comments_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_article_comments_updated_at BEFORE UPDATE ON public.article_comments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: dataset_entries update_dataset_entries_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_dataset_entries_updated_at BEFORE UPDATE ON public.dataset_entries FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: stories update_datasets_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_datasets_updated_at BEFORE UPDATE ON public.stories FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: profiles update_profiles_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: article_attachments article_attachments_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_attachments
    ADD CONSTRAINT article_attachments_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: article_comments article_comments_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_comments
    ADD CONSTRAINT article_comments_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: article_tags article_tags_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_tags
    ADD CONSTRAINT article_tags_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: article_tags article_tags_tag_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.article_tags
    ADD CONSTRAINT article_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES public.tags(id) ON DELETE CASCADE;


--
-- Name: articles articles_cluster_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_cluster_id_fkey FOREIGN KEY (cluster_id) REFERENCES public.story_clusters(id) ON DELETE SET NULL;


--
-- Name: articles articles_feed_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_feed_id_fkey FOREIGN KEY (feed_id) REFERENCES public.feeds(id) ON DELETE CASCADE;


--
-- Name: crawler_data_points crawler_data_points_feed_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.crawler_data_points
    ADD CONSTRAINT crawler_data_points_feed_id_fkey FOREIGN KEY (feed_id) REFERENCES public.feeds(id) ON DELETE CASCADE;


--
-- Name: dataset_automations dataset_automations_story_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dataset_automations
    ADD CONSTRAINT dataset_automations_story_id_fkey FOREIGN KEY (story_id) REFERENCES public.stories(id) ON DELETE CASCADE;


--
-- Name: dataset_entries dataset_entries_dataset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dataset_entries
    ADD CONSTRAINT dataset_entries_dataset_id_fkey FOREIGN KEY (dataset_id) REFERENCES public.stories(id) ON DELETE CASCADE;


--
-- Name: dataset_fields dataset_fields_dataset_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dataset_fields
    ADD CONSTRAINT dataset_fields_dataset_id_fkey FOREIGN KEY (dataset_id) REFERENCES public.stories(id) ON DELETE CASCADE;


--
-- Name: entry_articles entry_articles_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry_articles
    ADD CONSTRAINT entry_articles_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: entry_articles entry_articles_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry_articles
    ADD CONSTRAINT entry_articles_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES public.dataset_entries(id) ON DELETE CASCADE;


--
-- Name: entry_values entry_values_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry_values
    ADD CONSTRAINT entry_values_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES public.dataset_entries(id) ON DELETE CASCADE;


--
-- Name: entry_values entry_values_field_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry_values
    ADD CONSTRAINT entry_values_field_id_fkey FOREIGN KEY (field_id) REFERENCES public.dataset_fields(id) ON DELETE CASCADE;


--
-- Name: feed_sync_status feed_sync_status_feed_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.feed_sync_status
    ADD CONSTRAINT feed_sync_status_feed_id_fkey FOREIGN KEY (feed_id) REFERENCES public.feeds(id) ON DELETE CASCADE;


--
-- Name: mcp_oauth_codes mcp_oauth_codes_client_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_client_id_fkey FOREIGN KEY (client_id) REFERENCES public.mcp_oauth_clients(client_id) ON DELETE CASCADE;


--
-- Name: mcp_oauth_requests mcp_oauth_requests_client_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_requests
    ADD CONSTRAINT mcp_oauth_requests_client_id_fkey FOREIGN KEY (client_id) REFERENCES public.mcp_oauth_clients(client_id) ON DELETE CASCADE;


--
-- Name: mcp_oauth_tokens mcp_oauth_tokens_client_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_oauth_tokens
    ADD CONSTRAINT mcp_oauth_tokens_client_id_fkey FOREIGN KEY (client_id) REFERENCES public.mcp_oauth_clients(client_id) ON DELETE CASCADE;


--
-- Name: mcp_usage mcp_usage_token_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.mcp_usage
    ADD CONSTRAINT mcp_usage_token_id_fkey FOREIGN KEY (token_id) REFERENCES public.mcp_oauth_tokens(id) ON DELETE SET NULL;


--
-- Name: newsletter_raw_emails newsletter_raw_emails_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_raw_emails
    ADD CONSTRAINT newsletter_raw_emails_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE SET NULL;


--
-- Name: newsletter_raw_emails newsletter_raw_emails_feed_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.newsletter_raw_emails
    ADD CONSTRAINT newsletter_raw_emails_feed_id_fkey FOREIGN KEY (feed_id) REFERENCES public.feeds(id) ON DELETE CASCADE;


--
-- Name: podcast_transcripts podcast_transcripts_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.podcast_transcripts
    ADD CONSTRAINT podcast_transcripts_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: podcast_transcripts podcast_transcripts_feed_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.podcast_transcripts
    ADD CONSTRAINT podcast_transcripts_feed_id_fkey FOREIGN KEY (feed_id) REFERENCES public.feeds(id) ON DELETE CASCADE;


--
-- Name: publication_issues publication_issues_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.publication_issues
    ADD CONSTRAINT publication_issues_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: publication_issues publication_issues_feed_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.publication_issues
    ADD CONSTRAINT publication_issues_feed_id_fkey FOREIGN KEY (feed_id) REFERENCES public.feeds(id) ON DELETE CASCADE;


--
-- Name: source_health_daily source_health_daily_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_daily
    ADD CONSTRAINT source_health_daily_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(user_id) ON DELETE CASCADE;


--
-- Name: source_health_events source_health_events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_events
    ADD CONSTRAINT source_health_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(user_id) ON DELETE CASCADE;


--
-- Name: source_health_reports source_health_reports_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_reports
    ADD CONSTRAINT source_health_reports_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(user_id) ON DELETE CASCADE;


--
-- Name: source_health_settings source_health_settings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_settings
    ADD CONSTRAINT source_health_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(user_id) ON DELETE CASCADE;


--
-- Name: source_health_work source_health_work_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.source_health_work
    ADD CONSTRAINT source_health_work_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(user_id) ON DELETE CASCADE;


--
-- Name: stories stories_update_feed_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stories
    ADD CONSTRAINT stories_update_feed_id_fkey FOREIGN KEY (update_feed_id) REFERENCES public.feeds(id) ON DELETE SET NULL;


--
-- Name: story_articles story_articles_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_articles
    ADD CONSTRAINT story_articles_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE CASCADE;


--
-- Name: story_articles story_articles_story_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_articles
    ADD CONSTRAINT story_articles_story_id_fkey FOREIGN KEY (story_id) REFERENCES public.stories(id) ON DELETE CASCADE;


--
-- Name: story_chat_messages story_chat_messages_story_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_chat_messages
    ADD CONSTRAINT story_chat_messages_story_id_fkey FOREIGN KEY (story_id) REFERENCES public.stories(id) ON DELETE CASCADE;


--
-- Name: story_config_history story_config_history_story_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_config_history
    ADD CONSTRAINT story_config_history_story_id_fkey FOREIGN KEY (story_id) REFERENCES public.stories(id) ON DELETE CASCADE;


--
-- Name: story_metric_values story_metric_values_story_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_metric_values
    ADD CONSTRAINT story_metric_values_story_id_fkey FOREIGN KEY (story_id) REFERENCES public.stories(id) ON DELETE CASCADE;


--
-- Name: story_runs story_runs_article_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_runs
    ADD CONSTRAINT story_runs_article_id_fkey FOREIGN KEY (article_id) REFERENCES public.articles(id) ON DELETE SET NULL;


--
-- Name: story_runs story_runs_story_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_runs
    ADD CONSTRAINT story_runs_story_id_fkey FOREIGN KEY (story_id) REFERENCES public.stories(id) ON DELETE CASCADE;


--
-- Name: story_summary_history story_summary_history_story_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.story_summary_history
    ADD CONSTRAINT story_summary_history_story_id_fkey FOREIGN KEY (story_id) REFERENCES public.stories(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--

-- Account security
CREATE TABLE public.auth_passkeys (
    id uuid PRIMARY KEY,
    user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    credential_id text NOT NULL UNIQUE CHECK (length(credential_id) BETWEEN 1 AND 1400),
    public_key bytea NOT NULL,
    counter bigint NOT NULL DEFAULT 0 CHECK (counter >= 0),
    transports text[] NOT NULL DEFAULT '{}',
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz
);
CREATE INDEX auth_passkeys_user_idx ON public.auth_passkeys(user_id);
CREATE TABLE public.auth_totp_factors (
    user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    factor_uid text NOT NULL CHECK (length(factor_uid) BETWEEN 1 AND 256),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, factor_uid)
);
CREATE TABLE public.auth_security_challenges (
    id uuid PRIMARY KEY,
    user_id text REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('register', 'authenticate', 'totp-enroll')),
    challenge text NOT NULL,
    factor_ids text[] NOT NULL DEFAULT '{}',
    expires_at timestamptz NOT NULL,
    CHECK (kind = 'authenticate' OR user_id IS NOT NULL)
);
CREATE INDEX auth_security_challenges_expiry_idx ON public.auth_security_challenges(expires_at);
CREATE INDEX auth_security_challenges_user_idx ON public.auth_security_challenges(user_id);

-- X billing diagnostics and short renewable work leases (2026-11-06).
ALTER TABLE public.articles ADD COLUMN x_news_post_ids text[];
CREATE TABLE public.x_api_usage_daily (
 user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
 source_key text NOT NULL, feed_id uuid REFERENCES public.feeds(id) ON DELETE CASCADE,
 day date NOT NULL,
 operation text NOT NULL CHECK(operation IN ('news_search','news_lookup','posts_lookup','timeline','user_lookup','following_import','key_test_news')),
 requests integer NOT NULL DEFAULT 0, failures integer NOT NULL DEFAULT 0,
 news integer NOT NULL DEFAULT 0, posts integer NOT NULL DEFAULT 0, users integer NOT NULL DEFAULT 0, media integer NOT NULL DEFAULT 0,
 new_articles integer NOT NULL DEFAULT 0, updated_articles integer NOT NULL DEFAULT 0, unchanged_articles integer NOT NULL DEFAULT 0,
 PRIMARY KEY(user_id,source_key,day,operation), CHECK(source_key=coalesce(feed_id::text,'account'))
);
CREATE INDEX x_api_usage_user_day ON public.x_api_usage_daily(user_id,day);
CREATE INDEX x_api_usage_feed ON public.x_api_usage_daily(feed_id);
CREATE TABLE public.x_api_work (
 user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
 work_key text NOT NULL, token uuid NOT NULL, expires_at timestamptz NOT NULL,
 PRIMARY KEY(user_id,work_key)
);

\unrestrict RwTqci59vtcKX9b4v0zn267PPGYauNkRAzQSuftw1xkKHQ5Fw7L8ZbgcwrVqIBg
-- Run as the baseline owner, in one transaction.
CREATE TABLE public.adapter_definitions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
    kind text NOT NULL CHECK (kind IN ('newsletter', 'crawler', 'editorialDefaults')),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
    current_version_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, id)
);

CREATE TABLE public.adapter_definition_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    definition_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND octet_length(definition::text) <= 524288),
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by text NOT NULL CHECK (created_by = user_id),
    FOREIGN KEY (user_id, definition_id) REFERENCES public.adapter_definitions(user_id, id) ON DELETE CASCADE,
    UNIQUE (definition_id, version),
    UNIQUE (definition_id, id),
    UNIQUE (user_id, id)
);
ALTER TABLE public.adapter_definitions ADD FOREIGN KEY (id, current_version_id)
    REFERENCES public.adapter_definition_versions(definition_id, id);

CREATE TABLE public.feed_adapter_bindings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    feed_id uuid NOT NULL UNIQUE REFERENCES public.feeds(id) ON DELETE CASCADE,
    definition_version_id uuid NOT NULL,
    mode text NOT NULL CHECK (mode IN ('shadow', 'active')),
    publish_mode text NOT NULL DEFAULT 'item' CHECK (publish_mode IN ('item', 'issue')),
    include_in_search boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    paused_at timestamptz,
    FOREIGN KEY (user_id, definition_version_id) REFERENCES public.adapter_definition_versions(user_id, id) ON DELETE CASCADE,
    UNIQUE (user_id, id),
    UNIQUE (user_id, feed_id, id)
);

CREATE TABLE public.adapter_records (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    feed_id uuid NOT NULL,
    binding_id uuid NOT NULL,
    identity_key text NOT NULL CHECK (identity_key ~ '^[0-9a-f]{64}$'),
    article_id uuid REFERENCES public.articles(id) ON DELETE SET NULL,
    fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object' AND octet_length(fields::text) <= 2097152),
    observed_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, feed_id, binding_id) REFERENCES public.feed_adapter_bindings(user_id, feed_id, id) ON DELETE CASCADE,
    UNIQUE (feed_id, identity_key)
);

CREATE TABLE public.adapter_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    binding_id uuid NOT NULL,
    idempotency_key text NOT NULL UNIQUE CHECK (idempotency_key ~ '^[0-9a-f]{64}$'),
    lease_owner uuid,
    lease_expires_at timestamptz,
    generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed','paused')),
    shadow boolean NOT NULL,
    checkpoint jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(checkpoint) = 'object' AND octet_length(checkpoint::text) <= 8388608),
    counts jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(counts) = 'object' AND octet_length(counts::text) <= 2048),
    error_class text CHECK (length(error_class) <= 32),
    available_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    FOREIGN KEY (user_id, binding_id) REFERENCES public.feed_adapter_bindings(user_id, id) ON DELETE CASCADE
);

CREATE TABLE public.adapter_audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    definition_id uuid NOT NULL,
    actor text NOT NULL CHECK (actor = user_id),
    action text NOT NULL CHECK (length(action) BETWEEN 1 AND 64),
    digest text CHECK (digest ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, definition_id) REFERENCES public.adapter_definitions(user_id, id) ON DELETE CASCADE
);

-- One reusable minute counter per scope, shared by all workers and tenants.
CREATE TABLE public.adapter_rate_limits (
    scope_key text PRIMARY KEY CHECK (scope_key ~ '^[0-9a-f]{64}$'),
    window_start timestamptz NOT NULL,
    used integer NOT NULL CHECK (used > 0)
);
CREATE INDEX adapter_rate_expiry ON public.adapter_rate_limits (window_start);
CREATE INDEX adapter_definitions_owner_page ON public.adapter_definitions (user_id, updated_at DESC, id DESC);
CREATE INDEX adapter_records_owner_page ON public.adapter_records (user_id, observed_at DESC, id DESC);
CREATE INDEX idx_mcp_search_adapter_record ON public.adapter_records USING gin
    (to_tsvector('simple'::regconfig, coalesce(fields->>'title','') || ' ' || coalesce(fields->>'description','')));
CREATE INDEX adapter_runs_ready ON public.adapter_runs (available_at, id) WHERE status IN ('pending','running');
CREATE INDEX adapter_runs_owner_page ON public.adapter_runs (user_id, started_at DESC, id DESC);
CREATE INDEX adapter_runs_binding ON public.adapter_runs (binding_id) WHERE status IN ('pending','running');
CREATE INDEX adapter_audit_owner_page ON public.adapter_audit_events (user_id, created_at DESC, id DESC);

-- C4 adds observation history alongside the A2 current record.
CREATE TABLE public.adapter_record_observations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    binding_id uuid NOT NULL,
    definition_version_id uuid NOT NULL,
    observation_key text NOT NULL CHECK (observation_key ~ '^[0-9a-f]{64}$'),
    input_id text NOT NULL CHECK (length(input_id) BETWEEN 1 AND 1024),
    card_index integer NOT NULL CHECK (card_index BETWEEN 0 AND 499),
    copied boolean NOT NULL DEFAULT false,
    identity_key text CHECK (identity_key ~ '^[0-9a-f]{64}$'),
    observed_at timestamptz NOT NULL CHECK (isfinite(observed_at)),
    fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object' AND octet_length(fields::text) <= 2097152),
    resolution jsonb CHECK (jsonb_typeof(resolution) = 'object' AND octet_length(resolution::text) <= 32768),
    -- A copy can create an intentionally unpublished record. A deleted live article stays deleted.
    record_only boolean NOT NULL DEFAULT false,
    current_record_id uuid UNIQUE REFERENCES public.adapter_records(id) ON DELETE SET NULL,
    CHECK (current_record_id IS NULL OR identity_key IS NOT NULL),
    FOREIGN KEY (user_id, binding_id) REFERENCES public.feed_adapter_bindings(user_id, id) ON DELETE CASCADE,
    FOREIGN KEY (user_id, definition_version_id) REFERENCES public.adapter_definition_versions(user_id, id) ON DELETE CASCADE,
    UNIQUE (user_id, binding_id, id),
    UNIQUE (user_id, binding_id, observation_key)
);

ALTER TABLE public.adapter_records ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
-- A2 did not capture insertion time. Approximate it once for existing local records.
UPDATE public.adapter_records SET created_at = observed_at WHERE created_at IS DISTINCT FROM observed_at;

CREATE FUNCTION public.adapter_records_guard_created_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'adapter_records.created_at is immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER adapter_records_guard_created_at BEFORE UPDATE ON public.adapter_records
    FOR EACH ROW EXECUTE FUNCTION public.adapter_records_guard_created_at();

DROP INDEX IF EXISTS public.adapter_records_owner_page;
CREATE INDEX adapter_records_owner_page ON public.adapter_records (user_id, created_at DESC, id DESC);
CREATE INDEX adapter_current_binding_page ON public.adapter_records (user_id, binding_id, created_at DESC, id DESC);

CREATE INDEX adapter_observations_page ON public.adapter_record_observations
    (user_id, binding_id, observed_at DESC, id DESC);
CREATE INDEX adapter_observations_latest ON public.adapter_record_observations
    (user_id, binding_id, identity_key, observed_at DESC, card_index DESC, observation_key DESC)
    WHERE identity_key IS NOT NULL;

CREATE TABLE public.adapter_record_values (
    user_id text NOT NULL,
    binding_id uuid NOT NULL,
    observation_id uuid NOT NULL,
    field_name text NOT NULL CHECK (length(field_name) BETWEEN 1 AND 48),
    filterable boolean NOT NULL,
    value_text text COLLATE "C",
    value_num numeric,
    currency text CHECK (currency ~ '^[A-Z]{3}$'),
    qualifier text CHECK (qualifier IS NULL OR (currency IS NOT NULL AND length(qualifier) BETWEEN 1 AND 48)),
    value_date date,
    value_bool boolean,
    CHECK ((currency IS NULL AND num_nonnulls(value_text, value_num, value_date, value_bool) = 1)
        OR (currency IS NOT NULL AND num_nonnulls(value_text, value_date, value_bool) = 0)),
    PRIMARY KEY (user_id, binding_id, observation_id, field_name),
    FOREIGN KEY (user_id, binding_id, observation_id)
        REFERENCES public.adapter_record_observations(user_id, binding_id, id) ON DELETE CASCADE
);
-- Bound the indexed prefix even for a long Unicode string. Reads compare the full text on ties.
CREATE INDEX adapter_values_text ON public.adapter_record_values
    (user_id, binding_id, field_name, left(value_text, 256), observation_id) WHERE filterable AND value_text IS NOT NULL;
CREATE INDEX adapter_values_num ON public.adapter_record_values
    (user_id, binding_id, field_name, value_num, observation_id) WHERE filterable AND value_num IS NOT NULL;
CREATE INDEX adapter_values_date ON public.adapter_record_values
    (user_id, binding_id, field_name, value_date, observation_id) WHERE filterable AND value_date IS NOT NULL;
CREATE INDEX adapter_values_bool ON public.adapter_record_values
    (user_id, binding_id, field_name, value_bool, observation_id) WHERE filterable AND value_bool IS NOT NULL;
-- Additive A3 migration. Apply after adapter-ingestion.up.sql.
CREATE TABLE public.adapter_proposals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    definition_id uuid NOT NULL,
    base_revision integer NOT NULL CHECK (base_revision >= 0),
    candidate jsonb NOT NULL CHECK (jsonb_typeof(candidate) = 'object' AND octet_length(candidate::text) <= 524288),
    candidate_digest text NOT NULL CHECK (candidate_digest ~ '^[0-9a-f]{64}$'),
    samples jsonb NOT NULL CHECK (jsonb_typeof(samples) = 'object' AND octet_length(samples::text) <= 524288),
    fixture_digest text NOT NULL CHECK (fixture_digest ~ '^[0-9a-f]{64}$'),
    result jsonb CHECK (jsonb_typeof(result) = 'object' AND octet_length(result::text) <= 2097152),
    superseded boolean NOT NULL DEFAULT false,
    confirmed_version_id uuid,
    FOREIGN KEY (user_id, definition_id) REFERENCES public.adapter_definitions(user_id,id) ON DELETE CASCADE,
    FOREIGN KEY (definition_id, confirmed_version_id) REFERENCES public.adapter_definition_versions(definition_id,id),
    UNIQUE (user_id, definition_id, id)
);

CREATE TABLE public.adapter_confirmation_receipts (
    token_digest text PRIMARY KEY CHECK (token_digest ~ '^[0-9a-f]{64}$'),
    user_id text NOT NULL,
    definition_id uuid NOT NULL,
    proposal_id uuid NOT NULL,
    intent_digest text NOT NULL CHECK (intent_digest ~ '^[0-9a-f]{64}$'),
    expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '15 minutes'),
    UNIQUE (user_id, definition_id),
    FOREIGN KEY (user_id, definition_id, proposal_id)
        REFERENCES public.adapter_proposals(user_id, definition_id, id) ON DELETE CASCADE
);

CREATE TABLE public.adapter_model_budgets (
    user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    day date NOT NULL,
    charged integer NOT NULL CHECK (charged >= 0 AND charged <= 262144),
    blocked boolean NOT NULL DEFAULT false,
    PRIMARY KEY (user_id, day)
);

CREATE TABLE public.adapter_model_reservations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    day date NOT NULL,
    definition_id uuid NOT NULL,
    units integer NOT NULL CHECK (units BETWEEN 1 AND 262144),
    FOREIGN KEY (user_id, day) REFERENCES public.adapter_model_budgets(user_id, day) ON DELETE CASCADE,
    FOREIGN KEY (user_id, definition_id) REFERENCES public.adapter_definitions(user_id,id) ON DELETE CASCADE
);

-- Recap module migration (additive).
CREATE TABLE public.recap_editions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    key text NOT NULL, label text NOT NULL, enabled boolean NOT NULL,
    schedule jsonb, email_enabled boolean NOT NULL, period_mode text NOT NULL,
    deduplicate boolean NOT NULL, model text, audio jsonb, version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, key), UNIQUE (user_id, id)
);
CREATE TABLE public.recap_modules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL, edition_id uuid NOT NULL,
    key text NOT NULL, title text NOT NULL, emoji text, kind text NOT NULL, renderer text NOT NULL,
    enabled boolean NOT NULL, position integer NOT NULL, placement text NOT NULL, inputs jsonb NOT NULL,
    prompt_snippet text CHECK (length(prompt_snippet) <= 20000), always_include boolean NOT NULL,
    image_selector jsonb, widget_config jsonb, custom_ref jsonb, version integer NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, edition_id) REFERENCES public.recap_editions(user_id, id) ON DELETE CASCADE,
    UNIQUE (edition_id, key)
);
CREATE INDEX recap_modules_owner_order ON public.recap_modules(user_id, edition_id, position, id);
CREATE TABLE public.recap_module_revisions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    edition_id uuid, module_id uuid, action text NOT NULL, before jsonb, after jsonb,
    actor text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX recap_revisions_owner ON public.recap_module_revisions(user_id, created_at DESC, id DESC);
CREATE INDEX recap_revisions_edition ON public.recap_module_revisions(user_id, edition_id, created_at DESC, id DESC);
CREATE INDEX recap_revisions_module ON public.recap_module_revisions(user_id, module_id, created_at DESC, id DESC);
CREATE INDEX recap_dictionary_version ON public.recap_module_revisions
    (user_id, ((after->>'version')::integer) DESC) WHERE edition_id IS NULL;

CREATE TABLE public.recap_audio (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    digest_id uuid NOT NULL REFERENCES public.digests(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('read_aloud', 'discussion')),
    audio_url text, duration_seconds integer, file_size integer,
    started_at timestamptz, failure text,
    UNIQUE (digest_id, kind)
);

CREATE TABLE public.recap_pronunciations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    token text NOT NULL,
    spoken text,
    category text NOT NULL CHECK (category IN ('currency', 'unit', 'term', 'handle')),
    disabled boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (disabled OR spoken IS NOT NULL)
);
CREATE UNIQUE INDEX recap_pronunciations_global_token ON public.recap_pronunciations (token) WHERE user_id IS NULL;
CREATE UNIQUE INDEX recap_pronunciations_owner_token ON public.recap_pronunciations (user_id, token) WHERE user_id IS NOT NULL;

ALTER TABLE public.digests ADD COLUMN modules_snapshot jsonb;
-- End recap module migration.

-- Saved only while a copied sighting displaces a live projection.
SET LOCAL lock_timeout = '2s';
ALTER TABLE public.adapter_records ADD COLUMN copy_live_head jsonb;

-- Sparse listing lineage retained only while a copy overlaps live issue children.
SET LOCAL lock_timeout = '2s';
CREATE TABLE public.adapter_issue_copy_children (
    user_id text NOT NULL,
    binding_id uuid NOT NULL,
    identity_key text NOT NULL,
    record_id uuid PRIMARY KEY REFERENCES public.adapter_records(id) ON DELETE CASCADE,
    copy_head_id uuid NOT NULL,
    representative boolean NOT NULL,
    FOREIGN KEY (user_id, binding_id, copy_head_id)
        REFERENCES public.adapter_record_observations(user_id, binding_id, id) ON DELETE CASCADE
);
CREATE INDEX adapter_issue_copy_listing ON public.adapter_issue_copy_children (user_id, binding_id, identity_key);
CREATE INDEX adapter_issue_copy_observation ON public.adapter_issue_copy_children (copy_head_id);

-- Bounded, revision-fenced reader summaries.
ALTER TABLE public.feed_adapter_bindings ADD COLUMN listing_revision bigint NOT NULL DEFAULT 0;
CREATE INDEX adapter_records_binding_observed ON public.adapter_records
    (user_id, binding_id, observed_at DESC, id DESC);
CREATE TABLE public.adapter_view_cache (
    user_id text NOT NULL,
    binding_id uuid NOT NULL,
    slot smallint NOT NULL CHECK (slot BETWEEN 0 AND 63),
    cache_key text NOT NULL,
    revision bigint NOT NULL,
    body text NOT NULL,
    PRIMARY KEY (user_id, binding_id, slot),
    FOREIGN KEY (user_id, binding_id) REFERENCES public.feed_adapter_bindings(user_id,id) ON DELETE CASCADE
);
CREATE FUNCTION public.adapter_view_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.feed_adapter_bindings b SET listing_revision = listing_revision + 1
    WHERE (b.user_id,b.id) IN (SELECT user_id,binding_id FROM changed);
    RETURN NULL;
END
$$;
CREATE FUNCTION public.adapter_view_updated() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.feed_adapter_bindings b SET listing_revision = listing_revision + 1
    WHERE (b.user_id,b.id) IN (SELECT user_id,binding_id FROM changed UNION SELECT user_id,binding_id FROM previous);
    RETURN NULL;
END
$$;
CREATE TRIGGER adapter_records_view_insert AFTER INSERT ON public.adapter_records
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_view_changed();
CREATE TRIGGER adapter_records_view_delete AFTER DELETE ON public.adapter_records
    REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_view_changed();
CREATE TRIGGER adapter_records_view_update AFTER UPDATE ON public.adapter_records
    REFERENCING OLD TABLE AS previous NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_view_updated();
CREATE TRIGGER adapter_record_observations_view_insert AFTER INSERT ON public.adapter_record_observations
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_view_changed();
CREATE TRIGGER adapter_record_observations_view_delete AFTER DELETE ON public.adapter_record_observations
    REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_view_changed();
CREATE TRIGGER adapter_record_observations_view_update AFTER UPDATE ON public.adapter_record_observations
    REFERENCING OLD TABLE AS previous NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_view_updated();

-- Reevaluate ownership guards if a linked article changes parents.
CREATE FUNCTION public.adapter_view_article_moved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.feed_adapter_bindings b SET listing_revision = listing_revision + 1
    FROM public.adapter_records r WHERE r.article_id = NEW.id AND r.binding_id=b.id AND r.user_id=b.user_id;
    RETURN NULL;
END
$$;
CREATE TRIGGER adapter_view_article_moved AFTER UPDATE OF feed_id,user_id ON public.articles
    FOR EACH ROW WHEN ((OLD.feed_id,OLD.user_id) IS DISTINCT FROM (NEW.feed_id,NEW.user_id))
    EXECUTE FUNCTION public.adapter_view_article_moved();
-- Persist the definition's searchable projection so global search can use a GIN index.
CREATE FUNCTION public.adapter_search_text(data jsonb, names text[]) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT coalesce(string_agg(CASE WHEN jsonb_typeof(data->name)='object'
        THEN data->name->>'amount' ELSE data->>name END,' ' ORDER BY position),'')
    FROM unnest(names) WITH ORDINALITY AS names(name,position)
$$;
ALTER TABLE public.adapter_records ADD COLUMN search_fields text[] NOT NULL DEFAULT ARRAY['title','description'];
CREATE FUNCTION public.adapter_record_search_fields() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE names jsonb;
BEGIN
    SELECT coalesce(v.definition #> '{view,listing,searchFields}',v.definition #> '{view,searchFields}') INTO names
    FROM public.feed_adapter_bindings b JOIN public.adapter_definition_versions v ON v.id=b.definition_version_id AND v.user_id=b.user_id
    WHERE b.id=NEW.binding_id AND b.user_id=NEW.user_id FOR NO KEY UPDATE OF b;
    NEW.search_fields := CASE WHEN names IS NULL THEN ARRAY['title','description'] ELSE ARRAY(SELECT jsonb_array_elements_text(names)) END;
    RETURN NEW;
END
$$;
CREATE TRIGGER adapter_record_search_fields BEFORE INSERT OR UPDATE OF binding_id,user_id,search_fields ON public.adapter_records
    FOR EACH ROW EXECUTE FUNCTION public.adapter_record_search_fields();
CREATE FUNCTION public.adapter_search_repin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.adapter_records SET search_fields=DEFAULT WHERE binding_id=NEW.id AND user_id=NEW.user_id;
    RETURN NULL;
END
$$;
CREATE TRIGGER adapter_search_repin AFTER UPDATE OF definition_version_id ON public.feed_adapter_bindings
    FOR EACH ROW WHEN (OLD.definition_version_id IS DISTINCT FROM NEW.definition_version_id) EXECUTE FUNCTION public.adapter_search_repin();
-- Reapplying after a rollback also restores projections for already configured pins.
UPDATE public.adapter_records r SET search_fields=DEFAULT
FROM public.feed_adapter_bindings b JOIN public.adapter_definition_versions v
    ON v.id=b.definition_version_id AND v.user_id=b.user_id
WHERE r.binding_id=b.id AND r.user_id=b.user_id AND r.feed_id=b.feed_id
    AND coalesce(v.definition #> '{view,listing,searchFields}',v.definition #> '{view,searchFields}') IS NOT NULL;
CREATE INDEX adapter_record_declared_search ON public.adapter_records USING gin
    (to_tsvector('simple'::regconfig,public.adapter_search_text(fields,search_fields)));

-- Keep compatibility metadata on the pin. The original snapshots stay in place.
ALTER TABLE public.feed_adapter_bindings ADD COLUMN listing_history jsonb NOT NULL DEFAULT '{}';
CREATE FUNCTION public.adapter_listing_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    WITH versions AS (
        SELECT prior.id, prior.definition->'fields' AS original, pin.definition->'fields' AS current
        FROM public.adapter_definition_versions pin JOIN public.adapter_definition_versions prior
          ON prior.user_id=pin.user_id AND prior.definition_id=pin.definition_id AND prior.version<pin.version
        WHERE pin.user_id=NEW.user_id AND pin.id=NEW.definition_version_id
    ), masks AS (
        SELECT id, ARRAY(
            SELECT coalesce(a.name,b.name)
            FROM jsonb_to_recordset(original) a(name text,type text)
            FULL JOIN jsonb_to_recordset(current) b(name text,type text) USING (name)
            WHERE a.type IS DISTINCT FROM b.type ORDER BY 1
        ) AS excluded FROM versions
    )
    SELECT coalesce(jsonb_object_agg(id,excluded),'{}') ||
        jsonb_build_object('legacy',ARRAY(SELECT DISTINCT unnest(excluded) FROM masks ORDER BY 1))
    INTO NEW.listing_history FROM masks;
    RETURN NEW;
END
$$;
CREATE TRIGGER adapter_listing_history BEFORE INSERT OR UPDATE OF definition_version_id ON public.feed_adapter_bindings
    FOR EACH ROW EXECUTE FUNCTION public.adapter_listing_history();
UPDATE public.feed_adapter_bindings SET definition_version_id=definition_version_id;

ALTER TABLE public.adapter_records ADD COLUMN listing_version_id uuid,
    ADD COLUMN listing_excluded_fields text[] NOT NULL DEFAULT '{}';
-- Pre-observation records have no reliable source version. For these the trigger
-- uses the union of incompatible fields across all possible earlier versions.
UPDATE public.adapter_records r SET listing_version_id=o.definition_version_id
FROM public.adapter_record_observations o WHERE o.current_record_id=r.id AND o.user_id=r.user_id AND o.binding_id=r.binding_id;

CREATE OR REPLACE FUNCTION public.adapter_record_search_fields() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pin record;
DECLARE excluded jsonb;
BEGIN
    SELECT v.id,b.listing_history,coalesce(v.definition #> '{view,listing,searchFields}',
        v.definition #> '{view,searchFields}','["title","description"]') AS names INTO STRICT pin
    FROM public.feed_adapter_bindings b JOIN public.adapter_definition_versions v ON v.id=b.definition_version_id AND v.user_id=b.user_id
    WHERE b.id=NEW.binding_id AND b.user_id=NEW.user_id FOR NO KEY UPDATE OF b;
    IF TG_OP='INSERT' AND NEW.listing_version_id IS NULL THEN NEW.listing_version_id := pin.id; END IF;
    IF NEW.listing_version_id IS DISTINCT FROM pin.id THEN
        excluded := pin.listing_history->coalesce(NEW.listing_version_id::text,'legacy');
        IF excluded IS NULL THEN RAISE EXCEPTION 'Record version outside binding history'; END IF;
    END IF;
    NEW.listing_excluded_fields := ARRAY(SELECT jsonb_array_elements_text(excluded));
    NEW.search_fields := ARRAY(SELECT name FROM jsonb_array_elements_text(pin.names) name
        WHERE NOT (name=ANY(NEW.listing_excluded_fields)));
    RETURN NEW;
END
$$;
DROP TRIGGER adapter_record_search_fields ON public.adapter_records;
CREATE TRIGGER adapter_record_search_fields BEFORE INSERT OR UPDATE OF binding_id,user_id,listing_version_id,search_fields ON public.adapter_records
    FOR EACH ROW EXECUTE FUNCTION public.adapter_record_search_fields();
-- With only one possible version, even a pre-observation record has known provenance.
UPDATE public.adapter_records r SET search_fields=DEFAULT, listing_version_id=coalesce(r.listing_version_id,
    CASE WHEN b.listing_history - 'legacy' = '{}'::jsonb THEN b.definition_version_id END)
FROM public.feed_adapter_bindings b WHERE b.id=r.binding_id AND b.user_id=r.user_id;
-- The observation pointer is authoritative, including for a queued delivery or
-- copy writer that projects records without explicitly supplying a version.
CREATE FUNCTION public.adapter_record_origin_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.adapter_records r SET listing_version_id=o.definition_version_id
    FROM changed o WHERE o.current_record_id=r.id AND o.user_id=r.user_id AND o.binding_id=r.binding_id
        AND r.listing_version_id IS DISTINCT FROM o.definition_version_id;
    RETURN NULL;
END
$$;
CREATE TRIGGER adapter_record_origin_insert AFTER INSERT ON public.adapter_record_observations
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_record_origin_changed();
CREATE TRIGGER adapter_record_origin_update AFTER UPDATE ON public.adapter_record_observations
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_record_origin_changed();
CREATE TRIGGER adapter_issue_copy_view_insert AFTER INSERT ON public.adapter_issue_copy_children
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_view_changed();
CREATE TRIGGER adapter_issue_copy_view_update AFTER UPDATE ON public.adapter_issue_copy_children
    REFERENCING OLD TABLE AS previous NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_view_updated();
CREATE TRIGGER adapter_issue_copy_view_delete AFTER DELETE ON public.adapter_issue_copy_children
    REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION public.adapter_view_changed();

CREATE OR REPLACE FUNCTION public.adapter_search_repin() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous_marker text := current_setting('goodbrief.listing_repin',true);
    names text[];
    masks jsonb := NEW.listing_history || jsonb_build_object(NEW.definition_version_id, '[]'::jsonb);
BEGIN
    SELECT ARRAY(SELECT jsonb_array_elements_text(coalesce(v.definition #> '{view,listing,searchFields}',
        v.definition #> '{view,searchFields}','["title","description"]'))) INTO STRICT names
    FROM public.adapter_definition_versions v WHERE v.user_id=NEW.user_id AND v.id=NEW.definition_version_id;

    -- The binding update already holds the lock taken by ordinary record writers.
    -- Scope the marker to this binding and nested update. Errors roll it back.
    PERFORM set_config('goodbrief.listing_repin', NEW.id::text, true);
    WITH projections AS MATERIALIZED (
        SELECT key, excluded, ARRAY(SELECT name FROM unnest(names) name WHERE NOT (name=ANY(excluded))) AS searchable
        FROM jsonb_each(masks) mask
        CROSS JOIN LATERAL (SELECT ARRAY(SELECT jsonb_array_elements_text(mask.value)) AS excluded) fields
        UNION ALL
        -- Send an unknown origin through the ordinary validator so the entire pin fails.
        SELECT 'unknown', NULL::text[], NULL::text[]
    )
    UPDATE public.adapter_records r SET search_fields=p.searchable, listing_excluded_fields=p.excluded
    FROM projections p WHERE r.binding_id=NEW.id AND r.user_id=NEW.user_id
        AND p.key=CASE WHEN masks ? coalesce(r.listing_version_id::text,'legacy')
            THEN coalesce(r.listing_version_id::text,'legacy') ELSE 'unknown' END
        AND (r.search_fields,r.listing_excluded_fields) IS DISTINCT FROM (p.searchable,p.excluded);

    -- The transition table bumps the revision for changed records. Preserve the
    -- same bump for a populated binding whose projections were already correct.
    IF NOT FOUND THEN
        UPDATE public.feed_adapter_bindings SET listing_revision=listing_revision+1
        WHERE id=NEW.id AND user_id=NEW.user_id AND EXISTS (
            SELECT FROM public.adapter_records WHERE binding_id=NEW.id AND user_id=NEW.user_id);
    END IF;
    PERFORM set_config('goodbrief.listing_repin',coalesce(previous_marker,''),true);
    RETURN NULL;
END
$$;
CREATE OR REPLACE TRIGGER adapter_record_search_fields
    BEFORE INSERT OR UPDATE OF binding_id,user_id,listing_version_id,search_fields ON public.adapter_records
    FOR EACH ROW WHEN (pg_trigger_depth() <> 1 OR NEW.search_fields IS NULL OR
        current_setting('goodbrief.listing_repin',true) IS DISTINCT FROM NEW.binding_id::text)
    EXECUTE FUNCTION public.adapter_record_search_fields();
CREATE OR REPLACE TRIGGER adapter_records_guard_created_at BEFORE UPDATE ON public.adapter_records
    FOR EACH ROW WHEN (NEW.created_at IS DISTINCT FROM OLD.created_at) EXECUTE FUNCTION public.adapter_records_guard_created_at();
