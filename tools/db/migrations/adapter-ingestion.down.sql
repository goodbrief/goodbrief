-- Run as the baseline owner, in one transaction, after disabling ingestion.
DROP TABLE public.adapter_rate_limits, public.adapter_audit_events, public.adapter_runs,
    public.adapter_records, public.feed_adapter_bindings, public.adapter_definition_versions,
    public.adapter_definitions;
