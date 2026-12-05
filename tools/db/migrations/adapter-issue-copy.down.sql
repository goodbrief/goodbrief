SET LOCAL lock_timeout = '2s';
LOCK TABLE public.adapter_issue_copy_children IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM public.adapter_issue_copy_children) THEN
        RAISE EXCEPTION 'Roll back issue history copies before removing their lineage';
    END IF;
END $$;
DROP TABLE public.adapter_issue_copy_children;
