REVOKE ALL ON public.adapter_proposals, public.adapter_confirmation_receipts,
    public.adapter_model_budgets, public.adapter_model_reservations FROM :"runtime_role";
GRANT SELECT, INSERT ON public.adapter_proposals TO :"runtime_role";
GRANT UPDATE (result, superseded, confirmed_version_id) ON public.adapter_proposals TO :"runtime_role";
GRANT SELECT, INSERT, DELETE ON public.adapter_confirmation_receipts, public.adapter_model_reservations TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE (charged, blocked) ON public.adapter_model_budgets TO :"runtime_role";
