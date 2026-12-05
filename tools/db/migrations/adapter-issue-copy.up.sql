-- Sparse listing lineage retained only while a copy overlaps live issue children.
SET LOCAL lock_timeout = '2s';
CREATE TABLE public.adapter_issue_copy_children (
    user_id text NOT NULL,
    binding_id uuid NOT NULL,
    identity_key text NOT NULL,
    record_id uuid PRIMARY KEY REFERENCES public.adapter_records(id) ON DELETE CASCADE,
    copy_head_id uuid NOT NULL,
    representative boolean NOT NULL,
    FOREIGN KEY (user_id, binding_id, copy_head_id)
        REFERENCES public.adapter_record_observations(user_id, binding_id, id) ON DELETE CASCADE
);
CREATE INDEX adapter_issue_copy_listing ON public.adapter_issue_copy_children (user_id, binding_id, identity_key);
CREATE INDEX adapter_issue_copy_observation ON public.adapter_issue_copy_children (copy_head_id);
