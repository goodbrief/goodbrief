-- Operator entry point for a dedicated fresh database. Run with psql -X.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog;

-- Role names are required operator inputs. Missing and empty take the same path.
\if :{?owner_role}
\else
  \set owner_role ''
\endif
\if :{?runtime_role}
\else
  \set runtime_role ''
\endif
SELECT set_config('goodbrief.owner_role', :'owner_role', true) AS checked_owner,
       set_config('goodbrief.runtime_role', :'runtime_role', true) AS checked_runtime \gset

DO $$
DECLARE
  setting text;
  role_name text;
BEGIN
  IF current_setting('goodbrief.owner_role') = current_setting('goodbrief.runtime_role') THEN
    RAISE EXCEPTION 'owner_role and runtime_role must be distinct and nonempty';
  END IF;
  FOREACH setting IN ARRAY ARRAY['owner_role', 'runtime_role'] LOOP
    role_name := current_setting('goodbrief.' || setting);
    IF role_name !~ '^[a-z][a-z0-9_]{0,62}$' OR role_name ~ '^(pg_|cloudsql)'
       OR role_name IN ('public', 'none', 'postgres', current_user, session_user) THEN
      RAISE EXCEPTION 'Invalid %: expected a dedicated lowercase PostgreSQL role name', setting;
    END IF;
    IF EXISTS (SELECT FROM pg_roles r WHERE rolname = role_name
               AND (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
                    OR EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
                    OR EXISTS (SELECT FROM pg_database WHERE datdba = r.oid))) THEN
      RAISE EXCEPTION 'Invalid %: use a dedicated unprivileged NOLOGIN role without parent roles', setting;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', role_name);
    END IF;
  END LOOP;
END $$;

-- Never adopt the contents of an existing installation or an extension schema.
SELECT NOT EXISTS (SELECT FROM pg_depend WHERE refclassid = 'pg_namespace'::regclass
                   AND refobjid = 'public'::regnamespace) AS empty_schema \gset
\if :empty_schema
\else
  DO $$
  DECLARE
    owner_id oid := current_setting('goodbrief.owner_role')::regrole;
  BEGIN
    IF (SELECT nspowner FROM pg_namespace WHERE nspname = 'public') <> owner_id
       OR EXISTS (SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relowner <> owner_id)
       OR EXISTS (SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proowner <> owner_id)
       OR EXISTS (SELECT FROM pg_type WHERE typnamespace = 'public'::regnamespace AND typowner <> owner_id)
       OR EXISTS (SELECT FROM pg_extension WHERE extnamespace = 'public'::regnamespace)
       OR to_regclass('public.auth_passkeys') IS NULL THEN
      RAISE EXCEPTION 'owner_role must own the existing GoodBrief baseline; fresh installs require an empty public schema';
    END IF;
  END $$;
\endif

SELECT current_database() AS db_name \gset
GRANT :"owner_role" TO CURRENT_USER;
REVOKE CREATE, TEMPORARY ON DATABASE :"db_name" FROM PUBLIC, :"runtime_role";
GRANT CONNECT ON DATABASE :"db_name" TO :"runtime_role";
ALTER SCHEMA public OWNER TO :"owner_role";
-- The dump contains CREATE SCHEMA IF NOT EXISTS, which checks database CREATE.
GRANT CREATE ON DATABASE :"db_name" TO :"owner_role";
SET LOCAL ROLE :"owner_role";
REVOKE ALL ON SCHEMA public FROM PUBLIC, :"runtime_role";
GRANT USAGE ON SCHEMA public TO :"runtime_role";

\if :empty_schema
  \ir ../dev/schema.sql
  \ir seeds/recap-pronunciations.sql
\endif

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, :"runtime_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"runtime_role";
-- Older baselines can receive the additive adapter migration later.
SELECT to_regclass('public.adapter_definition_versions') IS NOT NULL AS adapter_versions_present \gset
\if :adapter_versions_present
  REVOKE UPDATE, DELETE ON public.adapter_definition_versions FROM :"runtime_role";
\endif
SELECT to_regclass('public.adapter_proposals') IS NOT NULL AS adapter_authoring_present \gset
\if :adapter_authoring_present
  REVOKE ALL ON public.adapter_proposals, public.adapter_confirmation_receipts,
      public.adapter_model_budgets, public.adapter_model_reservations FROM :"runtime_role";
  GRANT SELECT, INSERT ON public.adapter_proposals TO :"runtime_role";
  GRANT UPDATE (result, superseded, confirmed_version_id) ON public.adapter_proposals TO :"runtime_role";
  GRANT SELECT, INSERT, DELETE ON public.adapter_confirmation_receipts, public.adapter_model_reservations TO :"runtime_role";
  GRANT SELECT, INSERT, UPDATE (charged, blocked) ON public.adapter_model_budgets TO :"runtime_role";
\endif
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, :"runtime_role";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"runtime_role";
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, :"runtime_role";
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO :"runtime_role";

-- PostgreSQL adds per-schema default grants to global ones. Clear both scopes
-- so an existing owner role cannot pass on extra privileges or grant options.
ALTER DEFAULT PRIVILEGES REVOKE ALL ON TABLES FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES REVOKE ALL ON SEQUENCES FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES REVOKE ALL ON FUNCTIONS FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, :"runtime_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"runtime_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO :"runtime_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO :"runtime_role";

RESET ROLE;
REVOKE CREATE ON DATABASE :"db_name" FROM :"owner_role";

-- A previously created group might already own objects or have CREATE in
-- another schema. Fail the whole transaction if it still has DDL rights.
DO $$
DECLARE
  runtime_id oid := current_setting('goodbrief.runtime_role')::regrole;
BEGIN
  IF has_database_privilege(runtime_id, current_database(), 'CREATE,TEMPORARY')
     OR EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(runtime_id, oid, 'CREATE'))
     OR EXISTS (SELECT FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass
                AND refobjid = runtime_id AND deptype = 'o') THEN
    RAISE EXCEPTION 'Invalid runtime_role: use a role without ownership or DDL privileges';
  END IF;
END $$;
COMMIT;
