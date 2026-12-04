-- Run as the baseline owner, in one transaction.
CREATE TABLE public.adapter_definitions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
    kind text NOT NULL CHECK (kind IN ('newsletter', 'crawler', 'editorialDefaults')),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
    current_version_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, id)
);

CREATE TABLE public.adapter_definition_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    definition_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND octet_length(definition::text) <= 524288),
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by text NOT NULL CHECK (created_by = user_id),
    FOREIGN KEY (user_id, definition_id) REFERENCES public.adapter_definitions(user_id, id) ON DELETE CASCADE,
    UNIQUE (definition_id, version),
    UNIQUE (definition_id, id),
    UNIQUE (user_id, id)
);
ALTER TABLE public.adapter_definitions ADD FOREIGN KEY (id, current_version_id)
    REFERENCES public.adapter_definition_versions(definition_id, id);

CREATE TABLE public.feed_adapter_bindings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    feed_id uuid NOT NULL UNIQUE REFERENCES public.feeds(id) ON DELETE CASCADE,
    definition_version_id uuid NOT NULL,
    mode text NOT NULL CHECK (mode IN ('shadow', 'active')),
    publish_mode text NOT NULL DEFAULT 'item' CHECK (publish_mode IN ('item', 'issue')),
    include_in_search boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    paused_at timestamptz,
    FOREIGN KEY (user_id, definition_version_id) REFERENCES public.adapter_definition_versions(user_id, id) ON DELETE CASCADE,
    UNIQUE (user_id, id),
    UNIQUE (user_id, feed_id, id)
);

CREATE TABLE public.adapter_records (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    feed_id uuid NOT NULL,
    binding_id uuid NOT NULL,
    identity_key text NOT NULL CHECK (identity_key ~ '^[0-9a-f]{64}$'),
    article_id uuid REFERENCES public.articles(id) ON DELETE SET NULL,
    fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object' AND octet_length(fields::text) <= 2097152),
    observed_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, feed_id, binding_id) REFERENCES public.feed_adapter_bindings(user_id, feed_id, id) ON DELETE CASCADE,
    UNIQUE (feed_id, identity_key)
);

CREATE TABLE public.adapter_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    binding_id uuid NOT NULL,
    idempotency_key text NOT NULL UNIQUE CHECK (idempotency_key ~ '^[0-9a-f]{64}$'),
    lease_owner uuid,
    lease_expires_at timestamptz,
    generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed','paused')),
    shadow boolean NOT NULL,
    checkpoint jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(checkpoint) = 'object' AND octet_length(checkpoint::text) <= 8388608),
    counts jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(counts) = 'object' AND octet_length(counts::text) <= 2048),
    error_class text CHECK (length(error_class) <= 32),
    available_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    FOREIGN KEY (user_id, binding_id) REFERENCES public.feed_adapter_bindings(user_id, id) ON DELETE CASCADE
);

CREATE TABLE public.adapter_audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id text NOT NULL,
    definition_id uuid NOT NULL,
    actor text NOT NULL CHECK (actor = user_id),
    action text NOT NULL CHECK (length(action) BETWEEN 1 AND 64),
    digest text CHECK (digest ~ '^[0-9a-f]{64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (user_id, definition_id) REFERENCES public.adapter_definitions(user_id, id) ON DELETE CASCADE
);

-- One reusable minute counter per scope, shared by all workers and tenants.
CREATE TABLE public.adapter_rate_limits (
    scope_key text PRIMARY KEY CHECK (scope_key ~ '^[0-9a-f]{64}$'),
    window_start timestamptz NOT NULL,
    used integer NOT NULL CHECK (used > 0)
);
CREATE INDEX adapter_rate_expiry ON public.adapter_rate_limits (window_start);
CREATE INDEX adapter_definitions_owner_page ON public.adapter_definitions (user_id, updated_at DESC, id DESC);
CREATE INDEX adapter_records_owner_page ON public.adapter_records (user_id, observed_at DESC, id DESC);
CREATE INDEX idx_mcp_search_adapter_record ON public.adapter_records USING gin
    (to_tsvector('simple'::regconfig, coalesce(fields->>'title','') || ' ' || coalesce(fields->>'description','')));
CREATE INDEX adapter_runs_ready ON public.adapter_runs (available_at, id) WHERE status IN ('pending','running');
CREATE INDEX adapter_runs_owner_page ON public.adapter_runs (user_id, started_at DESC, id DESC);
CREATE INDEX adapter_runs_binding ON public.adapter_runs (binding_id) WHERE status IN ('pending','running');
CREATE INDEX adapter_audit_owner_page ON public.adapter_audit_events (user_id, created_at DESC, id DESC);
