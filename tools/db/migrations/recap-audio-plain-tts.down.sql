-- Restore the previous schema. Restore dictionary data from backup if required.
-- Keep current speech preferences. The previous application also supports Flash.
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE public.recap_module_revisions ALTER COLUMN edition_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS recap_dictionary_version ON public.recap_module_revisions
    (user_id, ((after->>'version')::integer) DESC) WHERE edition_id IS NULL;

CREATE TABLE IF NOT EXISTS public.recap_pronunciations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    token text NOT NULL,
    spoken text,
    category text NOT NULL CHECK (category IN ('currency', 'unit', 'term', 'handle')),
    disabled boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (disabled OR spoken IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS recap_pronunciations_global_token
    ON public.recap_pronunciations (token) WHERE user_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS recap_pronunciations_owner_token
    ON public.recap_pronunciations (user_id, token) WHERE user_id IS NOT NULL;

UPDATE public.recap_editions
SET audio = audio || '{"pronunciations":[]}'::jsonb
WHERE audio ? 'formats';

UPDATE public.recap_module_revisions
SET before = CASE
        WHEN before #> '{audio,formats}' IS NOT NULL THEN jsonb_set(before, '{audio,pronunciations}', '[]')
        WHEN before #> '{edition,audio,formats}' IS NOT NULL THEN jsonb_set(before, '{edition,audio,pronunciations}', '[]')
        ELSE before END,
    after = CASE
        WHEN after #> '{audio,formats}' IS NOT NULL THEN jsonb_set(after, '{audio,pronunciations}', '[]')
        WHEN after #> '{edition,audio,formats}' IS NOT NULL THEN jsonb_set(after, '{edition,audio,pronunciations}', '[]')
        ELSE after END
WHERE action LIKE '%_edition' AND module_id IS NULL;
COMMIT;
