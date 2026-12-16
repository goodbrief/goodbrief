-- Restore the previous reader layout. Retain formats, dictionary rows, revisions and extra episodes for re-upgrade.
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE public.digests ADD COLUMN audio_url text, ADD COLUMN audio_duration_seconds integer,
    ADD COLUMN audio_file_size integer, ADD COLUMN audio_generation_started_at timestamptz;
UPDATE public.digests d SET audio_url=a.audio_url, audio_duration_seconds=a.duration_seconds,
    audio_file_size=a.file_size, audio_generation_started_at=a.started_at
FROM public.recap_audio a WHERE d.id=a.digest_id AND a.kind='read_aloud';
COMMIT;
