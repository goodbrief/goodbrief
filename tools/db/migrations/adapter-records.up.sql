
-- C4 adds observation history alongside the A2 current record.
CREATE TABLE public.adapter_record_observations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    binding_id uuid NOT NULL,
    definition_version_id uuid NOT NULL,
    observation_key text NOT NULL CHECK (observation_key ~ '^[0-9a-f]{64}$'),
    input_id text NOT NULL CHECK (length(input_id) BETWEEN 1 AND 1024),
    card_index integer NOT NULL CHECK (card_index BETWEEN 0 AND 499),
    copied boolean NOT NULL DEFAULT false,
    identity_key text CHECK (identity_key ~ '^[0-9a-f]{64}$'),
    observed_at timestamptz NOT NULL CHECK (isfinite(observed_at)),
    fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object' AND octet_length(fields::text) <= 2097152),
    resolution jsonb CHECK (jsonb_typeof(resolution) = 'object' AND octet_length(resolution::text) <= 32768),
    -- A copy can create an intentionally unpublished record. A deleted live article stays deleted.
    record_only boolean NOT NULL DEFAULT false,
    current_record_id uuid UNIQUE REFERENCES public.adapter_records(id) ON DELETE SET NULL,
    CHECK (current_record_id IS NULL OR identity_key IS NOT NULL),
    FOREIGN KEY (user_id, binding_id) REFERENCES public.feed_adapter_bindings(user_id, id) ON DELETE CASCADE,
    FOREIGN KEY (user_id, definition_version_id) REFERENCES public.adapter_definition_versions(user_id, id) ON DELETE CASCADE,
    UNIQUE (user_id, binding_id, id),
    UNIQUE (user_id, binding_id, observation_key)
);

ALTER TABLE public.adapter_records ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
-- A2 did not capture insertion time. Approximate it once for existing local records.
UPDATE public.adapter_records SET created_at = observed_at WHERE created_at IS DISTINCT FROM observed_at;

CREATE FUNCTION public.adapter_records_guard_created_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'adapter_records.created_at is immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER adapter_records_guard_created_at BEFORE UPDATE ON public.adapter_records
    FOR EACH ROW EXECUTE FUNCTION public.adapter_records_guard_created_at();

DROP INDEX IF EXISTS public.adapter_records_owner_page;
CREATE INDEX adapter_records_owner_page ON public.adapter_records (user_id, created_at DESC, id DESC);
CREATE INDEX adapter_current_binding_page ON public.adapter_records (user_id, binding_id, created_at DESC, id DESC);

CREATE INDEX adapter_observations_page ON public.adapter_record_observations
    (user_id, binding_id, observed_at DESC, id DESC);
CREATE INDEX adapter_observations_latest ON public.adapter_record_observations
    (user_id, binding_id, identity_key, observed_at DESC, card_index DESC, observation_key DESC)
    WHERE identity_key IS NOT NULL;

CREATE TABLE public.adapter_record_values (
    user_id text NOT NULL,
    binding_id uuid NOT NULL,
    observation_id uuid NOT NULL,
    field_name text NOT NULL CHECK (length(field_name) BETWEEN 1 AND 48),
    filterable boolean NOT NULL,
    value_text text COLLATE "C",
    value_num numeric,
    currency text CHECK (currency ~ '^[A-Z]{3}$'),
    qualifier text CHECK (qualifier IS NULL OR (currency IS NOT NULL AND length(qualifier) BETWEEN 1 AND 48)),
    value_date date,
    value_bool boolean,
    CHECK ((currency IS NULL AND num_nonnulls(value_text, value_num, value_date, value_bool) = 1)
        OR (currency IS NOT NULL AND num_nonnulls(value_text, value_date, value_bool) = 0)),
    PRIMARY KEY (user_id, binding_id, observation_id, field_name),
    FOREIGN KEY (user_id, binding_id, observation_id)
        REFERENCES public.adapter_record_observations(user_id, binding_id, id) ON DELETE CASCADE
);
-- Bound the indexed prefix even for a long Unicode string. Reads compare the full text on ties.
CREATE INDEX adapter_values_text ON public.adapter_record_values
    (user_id, binding_id, field_name, left(value_text, 256), observation_id) WHERE filterable AND value_text IS NOT NULL;
CREATE INDEX adapter_values_num ON public.adapter_record_values
    (user_id, binding_id, field_name, value_num, observation_id) WHERE filterable AND value_num IS NOT NULL;
CREATE INDEX adapter_values_date ON public.adapter_record_values
    (user_id, binding_id, field_name, value_date, observation_id) WHERE filterable AND value_date IS NOT NULL;
CREATE INDEX adapter_values_bool ON public.adapter_record_values
    (user_id, binding_id, field_name, value_bool, observation_id) WHERE filterable AND value_bool IS NOT NULL;
