-- Preserve A2 current records and articles. This removes C4 history and typed indexes.
DROP TABLE public.adapter_record_values, public.adapter_record_observations;
DROP TRIGGER adapter_records_guard_created_at ON public.adapter_records;
DROP FUNCTION public.adapter_records_guard_created_at();
DROP INDEX public.adapter_current_binding_page, public.adapter_records_owner_page;
ALTER TABLE public.adapter_records DROP COLUMN created_at;
CREATE INDEX adapter_records_owner_page ON public.adapter_records (user_id, observed_at DESC, id DESC);
