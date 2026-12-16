-- Drain audio writers and readers first. See recap-audio-formats.md.
BEGIN;
SET LOCAL lock_timeout = '2s';
LOCK TABLE public.digests IN ACCESS EXCLUSIVE MODE;
ALTER TABLE public.recap_editions ADD COLUMN IF NOT EXISTS audio jsonb;
ALTER TABLE public.recap_module_revisions ALTER COLUMN edition_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS recap_dictionary_version ON public.recap_module_revisions
    (user_id, ((after->>'version')::integer) DESC) WHERE edition_id IS NULL;

CREATE TABLE IF NOT EXISTS public.recap_audio (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    digest_id uuid NOT NULL REFERENCES public.digests(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('read_aloud', 'discussion')),
    audio_url text, duration_seconds integer, file_size integer,
    started_at timestamptz, failure text,
    UNIQUE (digest_id, kind)
);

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

-- Preserve every field and the UUID signed into existing enclosures, also on re-upgrade.
INSERT INTO public.recap_audio (id, digest_id, kind, audio_url, duration_seconds, file_size, started_at)
SELECT id, id, 'read_aloud', audio_url, audio_duration_seconds, audio_file_size, audio_generation_started_at
FROM public.digests
WHERE COALESCE(audio_url, audio_duration_seconds::text, audio_file_size::text, audio_generation_started_at::text) IS NOT NULL
ON CONFLICT (digest_id, kind) DO UPDATE SET
    audio_url = EXCLUDED.audio_url, duration_seconds = EXCLUDED.duration_seconds,
    file_size = EXCLUDED.file_size, started_at = EXCLUDED.started_at;
DO $$
BEGIN
    IF EXISTS (SELECT FROM public.digests d LEFT JOIN public.recap_audio a ON a.digest_id=d.id AND a.kind='read_aloud'
        WHERE (d.audio_url,d.audio_duration_seconds,d.audio_file_size,d.audio_generation_started_at)
            IS DISTINCT FROM (a.audio_url,a.duration_seconds,a.file_size,a.started_at)
            OR (d.audio_url IS NOT NULL AND a.id IS DISTINCT FROM d.id)) THEN
        RAISE EXCEPTION 'Read-aloud migration mismatch';
    END IF;
END $$;
ALTER TABLE public.digests DROP COLUMN audio_url, DROP COLUMN audio_duration_seconds,
    DROP COLUMN audio_file_size, DROP COLUMN audio_generation_started_at;
COMMIT;
