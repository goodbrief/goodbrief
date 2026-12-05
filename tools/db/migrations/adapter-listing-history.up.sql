BEGIN;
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
COMMIT;
