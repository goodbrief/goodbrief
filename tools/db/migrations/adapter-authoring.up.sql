-- Additive A3 migration. Apply after adapter-ingestion.up.sql.
CREATE TABLE public.adapter_proposals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    definition_id uuid NOT NULL,
    base_revision integer NOT NULL CHECK (base_revision >= 0),
    candidate jsonb NOT NULL CHECK (jsonb_typeof(candidate) = 'object' AND octet_length(candidate::text) <= 524288),
    candidate_digest text NOT NULL CHECK (candidate_digest ~ '^[0-9a-f]{64}$'),
    samples jsonb NOT NULL CHECK (jsonb_typeof(samples) = 'object' AND octet_length(samples::text) <= 524288),
    fixture_digest text NOT NULL CHECK (fixture_digest ~ '^[0-9a-f]{64}$'),
    result jsonb CHECK (jsonb_typeof(result) = 'object' AND octet_length(result::text) <= 2097152),
    superseded boolean NOT NULL DEFAULT false,
    confirmed_version_id uuid,
    FOREIGN KEY (user_id, definition_id) REFERENCES public.adapter_definitions(user_id,id) ON DELETE CASCADE,
    FOREIGN KEY (definition_id, confirmed_version_id) REFERENCES public.adapter_definition_versions(definition_id,id),
    UNIQUE (user_id, definition_id, id)
);

CREATE TABLE public.adapter_confirmation_receipts (
    token_digest text PRIMARY KEY CHECK (token_digest ~ '^[0-9a-f]{64}$'),
    user_id text NOT NULL,
    definition_id uuid NOT NULL,
    proposal_id uuid NOT NULL,
    intent_digest text NOT NULL CHECK (intent_digest ~ '^[0-9a-f]{64}$'),
    expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '15 minutes'),
    UNIQUE (user_id, definition_id),
    FOREIGN KEY (user_id, definition_id, proposal_id)
        REFERENCES public.adapter_proposals(user_id, definition_id, id) ON DELETE CASCADE
);

CREATE TABLE public.adapter_model_budgets (
    user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    day date NOT NULL,
    charged integer NOT NULL CHECK (charged >= 0 AND charged <= 262144),
    blocked boolean NOT NULL DEFAULT false,
    PRIMARY KEY (user_id, day)
);

CREATE TABLE public.adapter_model_reservations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    day date NOT NULL,
    definition_id uuid NOT NULL,
    units integer NOT NULL CHECK (units BETWEEN 1 AND 262144),
    FOREIGN KEY (user_id, day) REFERENCES public.adapter_model_budgets(user_id, day) ON DELETE CASCADE,
    FOREIGN KEY (user_id, definition_id) REFERENCES public.adapter_definitions(user_id,id) ON DELETE CASCADE
);
