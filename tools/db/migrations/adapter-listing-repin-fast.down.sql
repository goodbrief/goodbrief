BEGIN;
CREATE OR REPLACE FUNCTION public.adapter_search_repin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.adapter_records SET search_fields=DEFAULT WHERE binding_id=NEW.id AND user_id=NEW.user_id;
    RETURN NULL;
END
$$;
CREATE OR REPLACE TRIGGER adapter_record_search_fields BEFORE INSERT OR UPDATE OF binding_id,user_id,listing_version_id,search_fields ON public.adapter_records
    FOR EACH ROW EXECUTE FUNCTION public.adapter_record_search_fields();
CREATE OR REPLACE TRIGGER adapter_records_guard_created_at BEFORE UPDATE ON public.adapter_records
    FOR EACH ROW EXECUTE FUNCTION public.adapter_records_guard_created_at();
COMMIT;
