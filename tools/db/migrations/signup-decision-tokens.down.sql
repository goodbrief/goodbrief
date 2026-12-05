-- Gate and drain the operations in signup-decision-tokens.md before rollback.
-- Give pending signups fresh UUIDs for the previous application to mail on its next poll.
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE public.profiles ADD COLUMN approval_token uuid;
UPDATE public.profiles
SET approval_token = gen_random_uuid(), approval_email_sent = false
WHERE approved = false AND signup_rejected_at IS NULL AND approval_expires_at > clock_timestamp();
ALTER TABLE public.profiles DROP COLUMN approval_token_digest, DROP COLUMN approval_expires_at,
    DROP COLUMN approval_mail_attempt, DROP COLUMN approval_mail_retry_at;
DO $$
BEGIN
    CREATE INDEX IF NOT EXISTS idx_profiles_approval_token ON public.profiles (approval_token)
        WHERE approval_token IS NOT NULL;
EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'Create idx_profiles_approval_token with a table owner role that has CREATE on schema public.';
END $$;
COMMIT;
