BEGIN;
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
COMMIT;
