SET LOCAL lock_timeout = '2s';
LOCK TABLE public.adapter_records IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
    IF EXISTS (SELECT FROM public.adapter_records WHERE copy_live_head IS NOT NULL) THEN
        RAISE EXCEPTION 'Roll back binding history copies before removing the saved live heads';
    END IF;
END $$;
ALTER TABLE public.adapter_records DROP COLUMN copy_live_head;
