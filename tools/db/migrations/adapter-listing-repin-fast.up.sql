BEGIN;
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
COMMIT;
