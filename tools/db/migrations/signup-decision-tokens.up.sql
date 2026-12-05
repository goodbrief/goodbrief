-- Gate and drain the operations in signup-decision-tokens.md before running.
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE public.profiles
    ADD COLUMN approval_token_digest text CHECK (approval_token_digest ~ '^[0-9a-f]{64}$'),
    ADD COLUMN approval_expires_at timestamp with time zone,
    ADD COLUMN approval_mail_attempt jsonb,
    ADD COLUMN approval_mail_retry_at timestamp with time zone;

-- Check under the table lock. Report only a count if a live link is shared.
DO $$
DECLARE shared_groups bigint;
BEGIN
    SELECT count(*) INTO shared_groups FROM (
        SELECT 1 FROM public.profiles WHERE approval_token IS NOT NULL
        GROUP BY approval_token HAVING count(*) > 1 AND bool_or(
            NOT approved AND signup_rejected_at IS NULL AND approval_email_sent
            AND created_at + interval '24 hours' > statement_timestamp())
    ) AS shared;
    IF shared_groups > 0 THEN
        RAISE EXCEPTION 'Signup decisions require reissue for % duplicate groups', shared_groups;
    END IF;
END $$;

UPDATE public.profiles
SET approval_token_digest = CASE
        WHEN approval_email_sent AND created_at + interval '24 hours' > statement_timestamp()
        THEN encode(sha256(convert_to(approval_token::text, 'UTF8')), 'hex') END,
    approval_email_sent = approval_email_sent AND approval_token IS NOT NULL,
    approval_expires_at = created_at + interval '24 hours'
WHERE NOT approved AND signup_rejected_at IS NULL;

ALTER TABLE public.profiles DROP COLUMN approval_token;
DO $$
BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_approval_token_digest ON public.profiles (approval_token_digest)
        WHERE approval_token_digest IS NOT NULL;
EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'Create idx_profiles_approval_token_digest with a table owner role that has CREATE on schema public.';
END $$;
COMMIT;
