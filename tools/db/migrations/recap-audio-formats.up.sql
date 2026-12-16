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

INSERT INTO public.recap_pronunciations (user_id, token, spoken, category) VALUES
    (NULL, '$', 'dollars', 'currency'),
    (NULL, 'US$', 'U S dollars', 'currency'),
    (NULL, 'USD', 'U S dollars', 'currency'),
    (NULL, '€', 'euros', 'currency'),
    (NULL, 'EUR', 'euros', 'currency'),
    (NULL, '£', 'pounds', 'currency'),
    (NULL, 'GBP', 'pounds', 'currency'),
    (NULL, 'CHF', 'Swiss francs', 'currency'),
    (NULL, 'A$', 'Australian dollars', 'currency'),
    (NULL, 'AUD', 'Australian dollars', 'currency'),
    (NULL, 'C$', 'Canadian dollars', 'currency'),
    (NULL, 'CAD', 'Canadian dollars', 'currency'),
    (NULL, 'JPY', 'Japanese yen', 'currency'),
    (NULL, 'INR', 'Indian rupees', 'currency'),
    (NULL, '₹', 'Indian rupees', 'currency'),
    (NULL, 'CNY', 'Chinese yuan', 'currency'),
    (NULL, 'HKD', 'Hong Kong dollars', 'currency'),
    (NULL, 'SGD', 'Singapore dollars', 'currency'),
    (NULL, 'GW', 'gigawatts', 'unit'),
    (NULL, 'GWh', 'gigawatt hours', 'unit'),
    (NULL, 'GWp', 'gigawatts peak', 'unit'),
    (NULL, 'MW', 'megawatts', 'unit'),
    (NULL, 'MWh', 'megawatt hours', 'unit'),
    (NULL, 'MWp', 'megawatts peak', 'unit'),
    (NULL, 'kW', 'kilowatts', 'unit'),
    (NULL, 'kWh', 'kilowatt hours', 'unit'),
    (NULL, 'TWh', 'terawatt hours', 'unit'),
    (NULL, 'kg', 'kilograms', 'unit'),
    (NULL, 'km', 'kilometers', 'unit'),
    (NULL, 'bps', 'basis points', 'unit'),
    (NULL, 'Pre-seed/Seed', 'Pre seed and seed', 'term'),
    (NULL, 'pre-seed/seed', 'pre seed and seed', 'term'),
    (NULL, 'A/B', 'A and B', 'term'),
    (NULL, 'A-B', 'A to B', 'term'),
    (NULL, 'A–B', 'A to B', 'term'),
    (NULL, 'A—B', 'A to B', 'term'),
    (NULL, '5G', 'five G', 'term'),
    (NULL, '4G', 'four G', 'term'),
    (NULL, '3D', 'three D', 'term'),
    (NULL, '2D', 'two D', 'term'),
    (NULL, '10-Q', 'ten Q', 'term'),
    (NULL, '10-K', 'ten K', 'term'),
    (NULL, 'GMV', 'G M V', 'term'),
    (NULL, 'VC', 'V C', 'term'),
    (NULL, 'VCs', 'V Cs', 'term'),
    (NULL, 'IPO', 'I P O', 'term'),
    (NULL, 'ARR', 'A R R', 'term'),
    (NULL, 'MRR', 'M R R', 'term'),
    (NULL, 'AI', 'A I', 'term'),
    (NULL, 'CEO', 'C E O', 'term'),
    (NULL, 'CFO', 'C F O', 'term'),
    (NULL, 'CTO', 'C T O', 'term'),
    (NULL, 'SaaS', 'sass', 'term'),
    (NULL, 'M&A', 'M and A', 'term'),
    (NULL, 'EBITDA', 'ebitda', 'term'),
    (NULL, 'B2B', 'B to B', 'term'),
    (NULL, 'B2C', 'B to C', 'term'),
    (NULL, 'ROI', 'R O I', 'term'),
    (NULL, 'R&D', 'R and D', 'term'),
    (NULL, 'Q1', 'first quarter', 'term'),
    (NULL, 'Q2', 'second quarter', 'term'),
    (NULL, 'Q3', 'third quarter', 'term'),
    (NULL, 'Q4', 'fourth quarter', 'term'),
    (NULL, 'U.S.', 'U S', 'term'),
    (NULL, 'U.K.', 'U K', 'term'),
    (NULL, 'US', 'U S', 'term'),
    (NULL, 'UK', 'U K', 'term'),
    (NULL, 'EU', 'E U', 'term')
ON CONFLICT (token) WHERE user_id IS NULL DO NOTHING;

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
