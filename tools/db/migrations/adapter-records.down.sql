-- Preserve A2 current records and articles. This removes C4 history and typed indexes.
DROP TABLE public.adapter_record_values, public.adapter_record_observations;
DROP INDEX public.adapter_current_binding_page;
