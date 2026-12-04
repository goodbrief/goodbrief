-- Run in the same transaction as adapter-ingestion.up.sql.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.adapter_definitions, public.feed_adapter_bindings,
    public.adapter_records, public.adapter_runs, public.adapter_audit_events, public.adapter_rate_limits
    TO :"runtime_role";
GRANT SELECT, INSERT ON public.adapter_definition_versions TO :"runtime_role";
REVOKE UPDATE, DELETE ON public.adapter_definition_versions FROM :"runtime_role";
