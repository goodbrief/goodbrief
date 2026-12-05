BEGIN;
DROP TRIGGER adapter_record_origin_update ON public.adapter_record_observations;
DROP TRIGGER adapter_record_origin_insert ON public.adapter_record_observations;
DROP FUNCTION public.adapter_record_origin_changed();
DROP TRIGGER adapter_record_search_fields ON public.adapter_records;
CREATE OR REPLACE FUNCTION public.adapter_record_search_fields() RETURNS trigger LANGUAGE plpgsql AS $$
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
UPDATE public.adapter_records SET search_fields=DEFAULT;
ALTER TABLE public.adapter_records DROP COLUMN listing_version_id, DROP COLUMN listing_excluded_fields;
DROP TRIGGER adapter_listing_history ON public.feed_adapter_bindings;
DROP FUNCTION public.adapter_listing_history();
ALTER TABLE public.feed_adapter_bindings DROP COLUMN listing_history;
DROP TRIGGER adapter_issue_copy_view_insert ON public.adapter_issue_copy_children;
DROP TRIGGER adapter_issue_copy_view_update ON public.adapter_issue_copy_children;
DROP TRIGGER adapter_issue_copy_view_delete ON public.adapter_issue_copy_children;
COMMIT;
