-- Back up dictionary data and drain audio and settings writers first.
BEGIN;
SET LOCAL lock_timeout = '2s';
LOCK TABLE public.recap_editions, public.recap_module_revisions IN ACCESS EXCLUSIVE MODE;

UPDATE public.recap_editions SET audio = audio - 'pronunciations'
WHERE audio ? 'pronunciations';

-- Edition edits store a direct snapshot. Deletions bundle the edition with its modules.
UPDATE public.recap_module_revisions
SET before = CASE WHEN jsonb_typeof(before) = 'object'
        THEN before #- '{audio,pronunciations}' #- '{edition,audio,pronunciations}' ELSE before END,
    after = CASE WHEN jsonb_typeof(after) = 'object'
        THEN after #- '{audio,pronunciations}' #- '{edition,audio,pronunciations}' ELSE after END
WHERE before #> '{audio,pronunciations}' IS NOT NULL OR after #> '{audio,pronunciations}' IS NOT NULL
   OR before #> '{edition,audio,pronunciations}' IS NOT NULL OR after #> '{edition,audio,pronunciations}' IS NOT NULL;

DELETE FROM public.recap_module_revisions
WHERE edition_id IS NULL AND action IN ('dictionary', 'rollback_dictionary');
ALTER TABLE public.recap_module_revisions ALTER COLUMN edition_id SET NOT NULL;
DROP INDEX public.recap_dictionary_version;
DROP TABLE public.recap_pronunciations;
COMMIT;
