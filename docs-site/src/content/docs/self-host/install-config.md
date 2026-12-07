---
title: "How do I keep my installation's settings in one config?"
description: "Validate installation identifiers and Secret Manager references and render environment settings for each GoodBrief component."
answer: "Keep identifiers and Secret Manager references in the store you choose. GoodBrief’s install-config tool reads them from the environment or a dotenv file, checks them against the installation contract and prints the settings for each component."
---

Keep instance identifiers, public reader settings and Secret Manager version references together. The tool reads a local file or exported environment variables. If you keep settings in a configuration service, supply its values through one of those inputs. The tool runs offline from a checkout with the repository’s Node version. Each service continues to read its existing environment and secret bindings.

Start with `config/install.example.env`. The contract in `config/install.schema.json` lists each setting’s components, accepted form and hosted default. Settings with no default stay absent. For example, the hosted API requires an explicit `API_BASE_URL` at startup. Firebase needs the installation’s project identifier, the database needs a connection and mail settings apply when mail is used. Validation checks the supplied settings. Use the component guides to determine which bindings your installation needs. [Google Cloud architecture](/self-host/architecture/)

## Pin the code and supply the instance configuration

Record the full public Git commit as `PUBLIC_SHA` in your private config-only layer.
This is an operator convention. The install schema accepts workload settings and
the public checkout has no layer-composition command. Keep the pin alongside
your config, outside `install.env`. In a fresh public clone with the selected
commit fetched, set the shell variable from your recorded pin and verify the
source before building from it:

```sh
read -r -p 'Full public commit from your private config-only layer: ' PUBLIC_SHA
git switch --detach "$PUBLIC_SHA"
test "$(git rev-parse HEAD)" = "$PUBLIC_SHA"
```

Start the instance file from `config/install.example.env`. Supply your copy as
`.private/install.env` in the selected checkout, or pass its path to
`--env-file`. Build the API and parser from the pinned public recipes. Render
the five component environments below. The reader consumes its values at build
time. Cloud Run receives its settings and separate Secret Manager bindings at
deploy time. Record the image digests with the pin. On upgrade, validate the
same instance file against the newly selected schema before applying migrations
or replacing workloads. [Google Cloud install guide](/self-host/install-guide/)

## Check and inspect settings

Run these commands from the repository root. Omit `--env-file` to use exported environment variables. When supplied, the file is the sole input. It accepts one assignment per line, quotes and `#` comments. Empty values count as unset.

```sh
node scripts/install-config.mjs validate --env-file config/install.example.env
node scripts/install-config.mjs print --env-file config/install.example.env
node scripts/install-config.mjs render --component api --env-file config/install.example.env
```

`validate` exits unsuccessfully and names the affected settings if a value is invalid. It warns about unrecognized installation names. `print` shows configured identifiers, references and defaults. Its destinations show the actual buckets and origins where historical fallbacks differ. For example, an unset imports binding leaves proxy uploads in the notes bucket. The reader’s same-origin request default and its fallback security-header destination also differ. [Deployment settings](/self-host/deployment-settings/)

## Render a component’s environment

Choose `api`, `recap-job`, `parser`, `reader-build` or `backup-job`. The output contains explicit assignments for that component. Omitted settings retain runtime fallback and legacy lookup behaviour. Use the assignments as dotenv data. Supply reader settings at build time and service settings to the corresponding workload.

The example selects `API_INGRESS=load-balancer` on the API and supplies its public HTTPS origin in `API_BASE_URL`. An unset or empty `API_INGRESS` keeps the existing `edge-worker` mode. [Reader and API ingress](/self-host/reader-and-api-ingress/)

Set `SCHEDULE_TIME_ZONE` for the API and recap job and `VITE_SCHEDULE_TIME_ZONE` for the reader build. Each defaults independently to `Europe/Zurich`. To change the schedule, use the same named IANA time zone in both settings and on the Cloud Scheduler jobs. [Scheduling time zone](/self-host/scheduling-time-zone/)

A reference such as `projects/your-project-id/secrets/example-database/versions/1` identifies a Secret Manager version. Rendered comments identify each binding. Configure the workload to inject the database credential into the named environment variable or mount a service secret at `/etc/goodbrief-secrets/<NAME>/value`. Reference fields belong to this offline contract. The tool has no access to secret material. Firebase’s `VITE_FIREBASE_API_KEY` is a public web client identifier visible in the browser bundle.

Local emulator settings, test connections, platform variables and recap execution inputs are described separately in the schema. [Google Cloud setup tracker](https://github.com/goodbrief/goodbrief/issues/39)

## Settings by workload

These are the installation settings recognized by the renderer. Rows marked “Example” show values to replace with your own. A dash means the contract supplies no value. “Empty” is an explicit empty-string default. The examples in the install guide choose explicit origins, buckets and identities for a new project. For the runtime fallbacks and the effective destinations on your checkout, run `print` locally. [Install schema](https://github.com/goodbrief/goodbrief/blob/main/config/install.schema.json) · [Bucket and origin fallback order](/self-host/deployment-settings/)

### Google Cloud project and region

| Setting | Default, fallback or example | Component |
| --- | --- | --- |
| `GCP_PROJECT` | — | api, recap-job, backup-job |
| `GCP_REGION` | Example: `us-central1` | api |

### Services

| Setting | Default, fallback or example | Component |
| --- | --- | --- |
| `RECAP_JOB_NAME` | Example: `example-recap` | api, recap-job |
| `RECAP_BACKGROUND_ENABLED` | `false` | api |
| `PDF_WORKER_SERVICE` | Example: `example-parser` | api |
| `PDF_WORKER_URL` | — | api |

### Storage

| Setting | Default, fallback or example | Component |
| --- | --- | --- |
| `STORAGE_BUCKET_ATTACHMENTS` | Example: `example-project-attachments` | api, recap-job |
| `STORAGE_BUCKET_IMPORTS` | Example: `example-project-imports` | api |
| `STORAGE_BUCKET_PARSER_INPUTS` | Example: `example-project-parser-inputs` | api, parser |
| `STORAGE_BUCKET_AUDIO` | Example: `example-project-audio` | api, recap-job |
| `STORAGE_BUCKET_BACKUPS` | Example: `example-project-backups` | api, backup-job |
| `STORAGE_BUCKET_RECOVERY_VAULT` | Example: `example-project-vault` | api, backup-job |
| `GCS_BUCKET` | — | api, recap-job |
| `GCS_ATTACHMENTS_BUCKET` | — | api |
| `GCS_IMPORTS_BUCKET` | — | api |
| `INPUT_BUCKET` | — | parser |

### Origins

| Setting | Default or fallback | Component |
| --- | --- | --- |
| `APP_ORIGIN` | Hosted reader origin | api, recap-job |
| `ADDITIONAL_READER_ORIGINS` | Empty | api |
| `WEBAUTHN_RP_ID` | Hostname of `APP_ORIGIN` | api |
| `API_BASE_URL` | — | api, recap-job |
| `PUBLIC_API_BASE` | `API_BASE_URL`, else the delivery fallback | api, recap-job |
| `CLOUD_RUN_API_URL` | — | api |
| `MARKETING_ORIGIN` | Hosted marketing origin | api |

### Mail

| Setting | Default or fallback | Component |
| --- | --- | --- |
| `DEFAULT_NEWSLETTER_DOMAIN` | Hosted mail domain | api |
| `INBOUND_EMAIL_DOMAIN` | `DEFAULT_NEWSLETTER_DOMAIN` | api |
| `ADMIN_ALERT_EMAIL` | — | api, recap-job |
| `SIGNUP_APPROVAL_EMAIL` | — | api |
| `ENTERPRISE_INTEREST_EMAIL` | — | api |
| `SIGNUP_DECISION_KEY_SECRET_REF` | — | api |
| `RESEND_API_KEY_SECRET_REF` | — | api, recap-job |
| `RESEND_WEBHOOK_SECRET_REF` | — | api |

### Scheduling

| Setting | Default, fallback or example | Component |
| --- | --- | --- |
| `STORY_TASKS_QUEUE` | Example: `example-stories` | api |
| `SCHEDULER_SERVICE_ACCOUNT` | Example: `<scheduler-account>@<project-id>.iam.gserviceaccount.com` | api |
| `SCHEDULE_TIME_ZONE` | `Europe/Zurich` | api, recap-job |

### Database

| Setting | Default, fallback or example | Component |
| --- | --- | --- |
| `DB_USER` | Example: `example_runtime` | api, recap-job |
| `DB_NAME` | Example: `example_database` | api, recap-job |
| `CLOUD_SQL_CONNECTION_NAME` | — | api, recap-job |
| `DB_HOST` | `/cloudsql/${CLOUD_SQL_CONNECTION_NAME}` | api, recap-job |
| `DB_PASSWORD_SECRET_REF` | — | api, recap-job |
| `DATABASE_URL_SECRET_REF` | — | api, recap-job |

### Backups

| Setting | Default or fallback | Component |
| --- | --- | --- |
| `BACKUP_API_ENABLED` | `true` | api |
| `AUTH_RECOVERY_KMS_KEY` | — | api, backup-job |

### Security

| Setting | Default or fallback | Component |
| --- | --- | --- |
| `API_INGRESS` | `edge-worker` | api |
| `EDGE_GATE` | `enforce` | api |
| `PROVIDER_KEYS_KMS_KEY` | — | api, recap-job, backup-job |
| `REQUIRE_ENCRYPTED_PROVIDER_KEYS` | `false` | api, recap-job |
| `SAFE_FETCH_ALLOWED_PORTS` | Empty | api, recap-job |
| `OWNER_USER_ID` | Empty | api, recap-job |
| `X_OAUTH_ALLOWED_USER_ID` | — | api |
| `LLM_DAILY_TOKEN_CAP` | `0` | api, recap-job |
| `LLM_USER_MONTHLY_TOKEN_CAP` | `0` | api, recap-job |

Before setting `REQUIRE_ENCRYPTED_PROVIDER_KEYS=true` on an existing installation, build the API and run `PROVIDER_KEY_MIGRATION_MODE=verify node dist/scripts/migrateProviderKeys.js`. Use `apply` only for leftover plaintext, then verify again. The command prints JSON counts only.
| `LLM_CAP_EXEMPT_USERS` | Empty | api, recap-job |
| `CRON_SECRET_REF` | — | api, recap-job |
| `EDGE_TOKEN_SECRET_REF` | — | api |
| `YOUTUBE_API_KEY_SECRET_REF` | — | api |
| `X_CLIENT_ID_SECRET_REF` | — | api |
| `X_CLIENT_SECRET_REF` | — | api |

Before deploying the edition-only API and recap worker, run the migration job from the candidate API image. Review its dry run, apply the reviewed plan digest, then confirm that a fresh dry run reports zero profiles awaiting import. [Migration instructions](https://github.com/goodbrief/goodbrief/blob/main/docs/recap-modules-migration.md)

### Reader build

Existing configurations can remove `VITE_SHARED_DOMAIN`. It had no effect on the reader.

| Setting | Default or fallback | Component |
| --- | --- | --- |
| `VITE_API_URL` | Empty (same-origin requests) | reader-build |
| `VITE_SCHEDULE_TIME_ZONE` | `Europe/Zurich` | reader-build |
| `VITE_FIREBASE_API_KEY` | — | reader-build |
| `VITE_FIREBASE_PROJECT_ID` | — | reader-build |
| `VITE_FIREBASE_AUTH_DOMAIN` | — | reader-build |
| `VITE_DEFAULT_NEWSLETTER_DOMAIN` | Hosted mail domain | reader-build |
| `VITE_SOURCE_GUIDE_URL` | — | reader-build |
