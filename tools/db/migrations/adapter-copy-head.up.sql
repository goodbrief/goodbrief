-- Saved only while a copied sighting displaces a live projection.
SET LOCAL lock_timeout = '2s';
ALTER TABLE public.adapter_records ADD COLUMN copy_live_head jsonb;
