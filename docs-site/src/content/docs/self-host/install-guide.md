---
title: "Install GoodBrief on Google Cloud"
description: "Set up the reader, API, private PDF parser, scheduled workers and database in a new Google Cloud project."
answer: "Start with a private install config. Create the resources in order, deploy the reader and API on separate HTTPS hosts, then verify a real signup, a scheduled feed check, a completed backup and an authorized MCP read."
---

## 1. Fill the install config

In a clean clone of `goodbrief/goodbrief`, run the commands from the repository root in Bash. Select a public commit and record its full SHA in your private config-only layer. Follow the [pin and config instructions](/self-host/install-config/#pin-the-code-and-supply-the-instance-configuration) before provisioning. Use Node and npm from `scripts/check-toolchain.mjs`, the Google Cloud CLI, Firebase CLI, Docker, the Cloud SQL Auth Proxy v2, a patched `psql` with `\restrict` support, `curl` and `jq`.

```bash
set +x
set -eo pipefail
umask 077
cfg=.private/install.env
mkdir -p .private
git check-ignore -q "$cfg"
test -e "$cfg" || cp config/install.example.env "$cfg"
node scripts/check-toolchain.mjs
test -f infra/images/api/Dockerfile
test -f infra/images/parser/Dockerfile
```

Edit the copy. Keep only identifiers, public Firebase web settings and Secret Manager references in it. Use literal values on each line. The validator does not expand shell variables. Its example supplies the shape of the names, not resources to use.

| In the private file | Choose for this installation |
| --- | --- |
| `GCP_PROJECT`, `GCP_REGION` | Your new project ID and one region supporting Cloud Run, Cloud SQL, Tasks, Scheduler and the parser base. |
| `APP_ORIGIN`, `API_BASE_URL`, `VITE_API_URL` | Two distinct HTTPS origins on domains you control, such as `https://reader.example.com` and `https://api.example.com`. Set both API values to the latter. Use hostnames without paths, ports or trailing slashes in this guide. |
| `API_INGRESS`, `BACKUP_API_ENABLED`, `RECAP_BACKGROUND_ENABLED`, `REQUIRE_ENCRYPTED_PROVIDER_KEYS` | Set to `load-balancer`, `false`, `true` and `true` respectively for this new project. |
| `RECAP_JOB_NAME`, `PDF_WORKER_SERVICE`, `STORY_TASKS_QUEUE` | Set explicitly, for example `gb-recap`, `gb-parser` and `gb-stories`. Leave `PDF_WORKER_URL` and `CLOUD_RUN_API_URL` empty until the services exist. |
| `SCHEDULER_SERVICE_ACCOUNT` | Use the full address of a dedicated account named `gb-scheduler` in your project. Step 5 creates it. |
| `SCHEDULE_TIME_ZONE`, `VITE_SCHEDULE_TIME_ZONE` | Set both to the same named time zone. Both default to `Europe/Zurich`. |
| `CLOUD_SQL_CONNECTION_NAME`, `DB_NAME`, `DB_USER` | Use `project:region:instance`, a new database and a dedicated password login. Use simple lowercase SQL identifiers. Reserve `gb_owner` and `gb_runtime` for the separate NOLOGIN roles. |
| Six `STORAGE_BUCKET_*` names | Choose six different globally unique bucket names in your project. |
| `PROVIDER_KEYS_KMS_KEY`, `AUTH_RECOVERY_KMS_KEY` | Choose two distinct key names in the same regional key ring and project. Follow the full resource path in the example. |
| `DB_PASSWORD_SECRET_REF`, `CRON_SECRET_REF` | Choose two different secrets in this project and version `1` for each. These are the two bindings used below. |
| `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_API_KEY` | Fill from the registered web app in step 3. Leave pending values empty. Use your own newsletter domain for `DEFAULT_NEWSLETTER_DOMAIN` and `VITE_DEFAULT_NEWSLETTER_DOMAIN`. Mail can stay unconfigured. |

Validation checks supplied values. The table also includes values that particular workloads need. Use the [install config reference](/self-host/install-config/) for accepted values and the [architecture](/self-host/architecture/) for the request paths.

**Success check.** Expect `Valid installation settings`. This and every success check below are read-only.

```bash
node scripts/install-config.mjs validate --env-file "$cfg"
```

## 2. Select the project and enable its APIs

**Human step.** Create a new Google Cloud project with the ID in the config and link billing. Authorize the operator's Google Cloud CLI, application default credentials for the proxy and Firebase Admin, and Firebase CLI on a trusted workstation. The operator must be able to create the resources below, bind IAM and act as the attached service accounts. Keep Google's managed service-agent grants. Confirm the budget before creating resources. Cloud SQL compute, disks and backups, the load balancer and IP, Cloud Run services and jobs, Hosting traffic, network transfer, Artifact Registry, bucket storage and operations, Scheduler, Tasks, logs, Secret Manager, KMS and Identity Platform usage can incur charges.

Use this shell for the rest of the guide. `load_config` imports only named contract fields as data. Run it after each edit. `gc` scopes every command to the chosen project. `absent` runs a read-only lookup, skips creation for existing resources and stops on an inconclusive error. Compare existing resources with the instructions before reusing them. Stop on a mismatch, including an unexpected IAM grant.

```bash
load_config() {
  node scripts/install-config.mjs validate --env-file "$cfg" || return 1
  local key value
  while IFS= read -r key && IFS= read -r value; do
    export "$key=$value"
  done < <(node -e '
    const fs = require("node:fs"), { parseEnv } = require("node:util");
    const fields = require("./config/install.schema.json").properties;
    const data = parseEnv(fs.readFileSync(process.argv[1], "utf8"));
    for (const key of Object.keys(fields)) console.log(key + "\n" + (data[key] ?? ""));
  ' "$cfg")
}
load_config
gc() { gcloud --project="$GCP_PROJECT" "$@"; }
absent() {
  local reason
  if reason=$(gc "$@" --format=none 2>&1); then return 1; fi
  case "$reason" in
    *PERMISSION_DENIED*|*UNAUTHENTICATED*|*Forbidden*|*"or you do not have permission"*) ;;
    *NOT_FOUND*|*"Image not found."*|*"was not found"*|*"does not exist"*|*"HTTPError 404"*) return 0 ;;
  esac
  printf 'Lookup inconclusive. Inspect the named resource before continuing.\n' >&2
  exit 1
}
api=gb-api
backup=gb-backup
repo=gb-images
instance=${CLOUD_SQL_CONNECTION_NAME##*:}
reader_host=${APP_ORIGIN#https://}
api_host=${API_BASE_URL#https://}
test "$CLOUD_SQL_CONNECTION_NAME" = "$GCP_PROJECT:$GCP_REGION:$instance"
test "$VITE_API_URL" = "$API_BASE_URL"
test "$reader_host" != "$api_host"
[[ $DB_USER =~ ^[a-z][a-z0-9_]{0,62}$ && $DB_NAME =~ ^[a-z][a-z0-9_]{0,62}$ ]]
[[ $DB_USER != gb_owner && $DB_USER != gb_runtime && $DB_USER != postgres ]]
test "$VITE_SCHEDULE_TIME_ZONE" = "$SCHEDULE_TIME_ZONE"
gc projects describe "$GCP_PROJECT" --format='value(lifecycleState)'
gc billing projects describe "$GCP_PROJECT" --format='value(billingEnabled)'
```

Expect `ACTIVE` and `True` before enabling services. API enablement is repeatable.

```bash
apis=(serviceusage cloudresourcemanager cloudbilling compute run sqladmin artifactregistry
      cloudtasks cloudscheduler storage secretmanager cloudkms iam iamcredentials
      firebase firebasehosting identitytoolkit securetoken logging)
services=()
for service in "${apis[@]}"; do services+=("$service.googleapis.com"); done
gc services enable "${services[@]}"
```

**Success check.** Every requested service appears in the enabled list. The loop exits successfully.

```bash
enabled=$(gc services list --enabled --format='value(config.name)')
for service in "${services[@]}"; do grep -Fxq "$service" <<<"$enabled" || exit 1; done
```

## 3. Register the reader with Firebase

**Human step.** In the Firebase console, add Firebase to the existing Cloud project. Use single-tenant Authentication with the native SCRYPT password configuration for identity backups. Open Authentication, enable Email/Password sign-in and add `reader_host` under authorized domains. Configure the verification email template and action domain for this project. If offering Firebase TOTP, enable Identity Platform and the TOTP provider. In Project settings register a web app, or select the existing one on a rerun. Copy its `projectId`, `authDomain` and public `apiKey` into the three `VITE_FIREBASE_*` fields. Open Hosting and initialize the project's default site. The custom reader domain comes later.

```bash
load_config
test "$VITE_FIREBASE_PROJECT_ID" = "$GCP_PROJECT"
test -n "$VITE_FIREBASE_API_KEY"
test -n "$VITE_FIREBASE_AUTH_DOMAIN"
```

**Success check.** The web app and default Hosting site are listed for the chosen project. Confirm the sign-in provider and reader domain in the console.

```bash
firebase apps:list WEB --project "$GCP_PROJECT"
firebase hosting:sites:list --project "$GCP_PROJECT"
```

## 4. Build and identify the images

```bash
if absent artifacts repositories describe "$repo" --location="$GCP_REGION"; then
  gc artifacts repositories create "$repo" --repository-format=docker --location="$GCP_REGION"
fi
registry="$GCP_REGION-docker.pkg.dev/$GCP_PROJECT/$repo"
read -rp 'Builder IAM member (user: or serviceAccount: principal): ' builder
gc artifacts repositories add-iam-policy-binding "$repo" --location="$GCP_REGION" \
  --member="$builder" --role=roles/artifactregistry.writer --format=none
```

Follow [Build images](/self-host/build-images/) to publish the `app` and `tools` targets from `infra/images/api/Dockerfile` and the managed parser from `infra/images/parser/Dockerfile`. Use the local Docker build in that guide with this project's region, ID and repository. In the image guide use `REGION="$GCP_REGION"`, `PROJECT_ID="$GCP_PROJECT"` and `REPOSITORY="$repo"` for the three placeholders. Keep the build context to reviewed source. After testing the images, publish missing commit tags and record the verified digests. On resume, compare any existing digest with the recorded one.

```bash
tag=$(git rev-parse HEAD)
parser_base="$GCP_REGION-docker.pkg.dev/serverless-runtimes/google-24-full/runtimes/nodejs24"
gc auth configure-docker "$GCP_REGION-docker.pkg.dev"
for name in api tools parser; do
  if absent artifacts docker images describe "$registry/$name:$tag"; then
    docker push "$registry/$name:$tag"
  fi
done
image_ref() {
  local digest
  digest=$(gc artifacts docker images describe "$registry/$1:$tag" --format='value(image_summary.digest)') || return 1
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  printf '%s@%s' "$registry/$1" "$digest"
}
app_image=$(image_ref api)
tools_image=$(image_ref tools)
parser_image=$(image_ref parser)
```

**Success check.** All three references are in this repository and resolve to the recorded digests.

```bash
for image in "$app_image" "$tools_image" "$parser_image"; do
  test "$(gc artifacts docker images describe "$image" --format='value(image_summary.digest)')" = "${image##*@}"
done
```

## 5. Separate the workload identities

Use dedicated accounts for the API, parser, recap worker, backup writer and each type of Scheduler target. The parser gets no project role. The API needs Firebase account management and configuration reads. The recap worker reads users for delivery. Only the backup writer exports password hash configuration. Add permissions on individual keys, secrets, buckets, queues and jobs in the later steps.

```bash
sa() { printf '%s@%s.iam.gserviceaccount.com' "$1" "$GCP_PROJECT"; }
api_sa=$(sa gb-api)
parser_sa=$(sa gb-parser)
recap_sa=$(sa gb-recap)
backup_sa=$(sa gb-backup)
backup_tick=$(sa gb-backup-tick)
test "$SCHEDULER_SERVICE_ACCOUNT" = "$(sa gb-scheduler)"
for id in gb-api gb-parser gb-recap gb-backup gb-scheduler gb-backup-tick; do
  if absent iam service-accounts describe "$(sa "$id")"; then
    gc iam service-accounts create "$id" --display-name="$id"
  fi
done

custom_role() {
  if absent iam roles describe "$1"; then
    gc iam roles create "$1" --title="$1" --permissions="$2" --stage=GA
  fi
}
custom_role gbApiAuth firebaseauth.users.get,firebaseauth.users.update,firebaseauth.users.delete,firebaseauth.configs.get
custom_role gbReadUser firebaseauth.users.get
custom_role gbExportAuth firebaseauth.users.get,firebaseauth.configs.get,firebaseauth.configs.getHashConfig
custom_role gbSignBlob iam.serviceAccounts.signBlob
custom_role gbWriteDirectory storage.objects.create,storage.objects.delete
role_prefix="projects/$GCP_PROJECT/roles"
project_grant() {
  gc projects add-iam-policy-binding "$GCP_PROJECT" --member="serviceAccount:$1" \
    --role="$2" --condition=None --format=none
}
project_grant "$api_sa" "$role_prefix/gbApiAuth"
project_grant "$recap_sa" "$role_prefix/gbReadUser"
project_grant "$backup_sa" "$role_prefix/gbExportAuth"
for principal in "$api_sa" "$recap_sa"; do
  project_grant "$principal" roles/cloudsql.client
done
gc iam service-accounts add-iam-policy-binding "$api_sa" \
  --member="serviceAccount:$api_sa" --role="$role_prefix/gbSignBlob" --format=none
```

The self-binding allows the API to sign scoped Storage URLs and Firebase custom tokens. Repeating the same binding retains a single member. Before reusing a custom role, compare its `includedPermissions` with the list above.

**Success check.** The six identities are enabled. The project bindings show the expected roles for API, recap and backup only. The parser and Scheduler callers have no project grants.

```bash
for id in gb-api gb-parser gb-recap gb-backup gb-scheduler gb-backup-tick; do
  gc iam service-accounts describe "$(sa "$id")" --format='value(email,disabled)'
done
gc projects get-iam-policy "$GCP_PROJECT" --flatten='bindings[].members' \
  --filter="bindings.members:gb-" --format='table(bindings.role,bindings.members)'
```

## 6. Create the encryption keys and secret bindings

Use symmetric software keys. The API wraps and unwraps provider credentials. The recap worker unwraps them. The backup writer can encrypt with the recovery key. Keep recovery decryption with a separate recovery operator.

```bash
provider=${PROVIDER_KEYS_KMS_KEY##*/}
recovery=${AUTH_RECOVERY_KMS_KEY##*/}
ring_path=${PROVIDER_KEYS_KMS_KEY%/cryptoKeys/*}
ring=${ring_path##*/}
test "$ring_path" = "projects/$GCP_PROJECT/locations/$GCP_REGION/keyRings/$ring"
test "$AUTH_RECOVERY_KMS_KEY" = "$ring_path/cryptoKeys/$recovery"
test "$provider" != "$recovery"
kms=(--location="$GCP_REGION" --keyring="$ring")
if absent kms keyrings describe "$ring" --location="$GCP_REGION"; then
  gc kms keyrings create "$ring" --location="$GCP_REGION"
fi
for key in "$provider" "$recovery"; do
  if absent kms keys describe "$key" "${kms[@]}"; then
    gc kms keys create "$key" "${kms[@]}" --purpose=encryption --protection-level=software
  fi
done
key_grant() {
  gc kms keys add-iam-policy-binding "$1" "${kms[@]}" \
    --member="serviceAccount:$2" --role="roles/cloudkms.$3" --format=none
}
key_grant "$provider" "$api_sa" cryptoKeyEncrypterDecrypter
key_grant "$provider" "$recap_sa" cryptoKeyDecrypter
key_grant "$recovery" "$backup_sa" cryptoKeyEncrypter
```

**Human step.** Generate a strong database login password in your password manager. At the hidden prompt, enter it for the database secret. You'll enter the same value at the PostgreSQL password prompt in step 8. The cron token is generated locally and sent directly to Secret Manager. Keep tracing and HTTP debug logging off. Grant the two runtime accounts access on these two secrets only.

```bash
secret_id() { local path=${1%/versions/*}; printf '%s' "${path##*/}"; }
db_secret=$(secret_id "$DB_PASSWORD_SECRET_REF")
cron_secret=$(secret_id "$CRON_SECRET_REF")
test "$DB_PASSWORD_SECRET_REF" = "projects/$GCP_PROJECT/secrets/$db_secret/versions/1"
test "$CRON_SECRET_REF" = "projects/$GCP_PROJECT/secrets/$cron_secret/versions/1"
test "$db_secret" != "$cron_secret"
for secret in "$db_secret" "$cron_secret"; do
  if absent secrets describe "$secret"; then
    gc secrets create "$secret" --replication-policy=automatic
  fi
  versions=$(gc secrets versions list "$secret" --format='value(name)')
  if [[ -z $versions ]]; then
    if [[ $secret == "$db_secret" ]]; then
      read -rsp 'Database login password: ' db_input
      printf '\n' >&2
      test -n "$db_input"
      printf '%s' "$db_input" | gc secrets versions add "$secret" --data-file=- --format=none
      unset db_input
    else
      node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))' |
        gc secrets versions add "$secret" --data-file=- --format=none
    fi
  fi
  for principal in "$api_sa" "$recap_sa"; do
    gc secrets add-iam-policy-binding "$secret" --member="serviceAccount:$principal" \
      --role=roles/secretmanager.secretAccessor --format=none
  done
done
```

Reuse an existing enabled version. Stop if the chosen version is disabled, destroyed or has unknown provenance. Rotating a value is a separate operation. Signup review works in the reader without a Resend key. [First admin and mail](/self-host/first-admin-and-mail/)

**Success check.** Expect `ENABLED` for both key primaries and both secret versions. These commands read metadata only.

```bash
for key in "$provider" "$recovery"; do
  gc kms keys describe "$key" "${kms[@]}" --format='value(primary.state)'
done
for secret in "$db_secret" "$cron_secret"; do
  gc secrets versions describe 1 --secret="$secret" --format='value(state)'
done
```

## 7. Create the private buckets

Use uniform bucket-level access and enforced public access prevention. Restrict browser uploads to the exact reader origin on the attachments bucket. The API manages live objects and scrubs the mutable backup during account erasure. The parser receives only a short-lived signed read for one input. The backup job can replace its daily directory object and append to the separate vault.

```bash
buckets=("$STORAGE_BUCKET_ATTACHMENTS" "$STORAGE_BUCKET_IMPORTS" "$STORAGE_BUCKET_PARSER_INPUTS"
         "$STORAGE_BUCKET_AUDIO" "$STORAGE_BUCKET_BACKUPS" "$STORAGE_BUCKET_RECOVERY_VAULT")
test "$(printf '%s\n' "${buckets[@]}" | sort -u | wc -l)" -eq 6
number=$(gc projects describe "$GCP_PROJECT" --format='value(projectNumber)')
for bucket in "${buckets[@]}"; do
  if absent storage buckets describe "gs://$bucket"; then
    gc storage buckets create "gs://$bucket" --location="$GCP_REGION" \
      --uniform-bucket-level-access --public-access-prevention
  fi
  test "$(gc storage buckets describe "gs://$bucket" --raw --format='value(projectNumber)')" = "$number"
done
jq -n --arg origin "$APP_ORIGIN" '[{origin:[$origin],method:["PUT"],
  responseHeader:["Content-Type","x-goog-content-length-range","x-goog-if-generation-match"],
  maxAgeSeconds:3600}]' > .private/cors.json
gc storage buckets update "gs://$STORAGE_BUCKET_ATTACHMENTS" --cors-file=.private/cors.json
for days in 365 7; do
  bucket=$STORAGE_BUCKET_BACKUPS
  if [[ $days == 7 ]]; then bucket=$STORAGE_BUCKET_RECOVERY_VAULT; fi
  jq -n --argjson days "$days" '{rule:[{action:{type:"Delete"},condition:{age:$days}}]}' \
    > ".private/lifecycle-$days.json"
  gc storage buckets update "gs://$bucket" --lifecycle-file=".private/lifecycle-$days.json"
done
bucket_grant() {
  gc storage buckets add-iam-policy-binding "gs://$1" \
    --member="serviceAccount:$2" --role="$3" "${@:4}" --format=none
}
for bucket in "${buckets[@]:0:5}"; do
  bucket_grant "$bucket" "$api_sa" roles/storage.objectUser
done
cache_prefix="projects/_/buckets/$STORAGE_BUCKET_ATTACHMENTS/objects/cached-images/"
bucket_grant "$STORAGE_BUCKET_ATTACHMENTS" "$recap_sa" roles/storage.objectUser \
  --condition="title=recap-images,expression=resource.name.startsWith('$cache_prefix')"
bucket_grant "$STORAGE_BUCKET_AUDIO" "$recap_sa" roles/storage.objectCreator
prefix="projects/_/buckets/$STORAGE_BUCKET_BACKUPS/objects/firebase-auth/"
bucket_grant "$STORAGE_BUCKET_BACKUPS" "$backup_sa" "$role_prefix/gbWriteDirectory" \
  --condition="title=daily-directory,expression=resource.name.startsWith('$prefix')"
bucket_grant "$STORAGE_BUCKET_RECOVERY_VAULT" "$backup_sa" roles/storage.objectCreator
```

CORS and lifecycle updates replace those policies. Reapply them only on these dedicated buckets after comparing existing rules. Lifecycle deletion and soft-delete retention are separate Cloud Storage policies. [Storage settings](/self-host/deployment-settings/#storage-buckets)

**Success check.** Each bucket shows the selected location, uniform access and enforced prevention. Check the exact reader origin and the two deletion ages.

```bash
for bucket in "${buckets[@]}"; do
  gc storage buckets describe "gs://$bucket" --raw \
    --format='json(location,iamConfiguration,cors,lifecycle)'
done
```

## 8. Initialize Cloud SQL with a limited login

Create a dedicated PostgreSQL instance with automated backups and point-in-time recovery. This example uses Enterprise edition, PostgreSQL 15 and a public IP for authenticated proxy connections. Keep the authorized networks list empty. Size the instance and the Cloud Run instance limits together. Each API or recap process can use five SQL connections.

```bash
if absent sql instances describe "$instance"; then
  gc sql instances create "$instance" --region="$GCP_REGION" --database-version=POSTGRES_15 \
    --edition=ENTERPRISE --tier=db-custom-1-3840 --assign-ip \
    --backup-start-time=02:00 --enable-point-in-time-recovery --deletion-protection
fi
gc sql instances describe "$instance" --format='value(state,connectionName)'
```

**Human step.** Verify `RUNNABLE` and the exact connection name. On the first setup only, set the `postgres` operator password using `gc sql users set-password postgres --instance="$instance" --prompt-for-password`. Store it separately from the runtime password. On a rerun, authenticate with the saved password. In a second trusted terminal, start the proxy from the checkout with the same connection name (repeat the config-loading lines from step 2 there). Leave it bound to loopback while performing the SQL and first-admin steps. Use an existing matching proxy if already running. [Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/postgres/connect-auth-proxy)

```bash
cloud-sql-proxy --address 127.0.0.1 --port 55432 "$CLOUD_SQL_CONNECTION_NAME"
```

Back in the install shell, create an empty database owned by the operator. `roles.sql` restores `tools/dev/schema.sql` as the schema owner and grants the runtime role its DML privileges. The SQL login is distinct from both NOLOGIN roles. Only reuse roles known to belong to this installation.

```bash
export PGHOST=127.0.0.1 PGPORT=55432
psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -v db="$DB_NAME" <<'SQL'
SELECT format('CREATE DATABASE %I TEMPLATE template0', :'db')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'db') \gexec
SQL
psql -X -U postgres -d "$DB_NAME" -v owner_role=gb_owner -v runtime_role=gb_runtime \
  -f tools/db/roles.sql
psql -X -U postgres -d "$DB_NAME" -v ON_ERROR_STOP=1 -v login="$DB_USER" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN INHERIT', :'login')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'login') \gexec
GRANT gb_runtime TO :"login";
SQL
```

**Human step.** Run `psql -X -U postgres -d "$DB_NAME" -c "\password $DB_USER"`. Enter the password saved in step 6 twice at the hidden prompts. Skip this on rerun once the login check passes. Repeating the role script with the same names retains the baseline and data. [Database roles](/self-host/database-roles/)

**Success check.** Authenticate as the runtime login. Expect `t, f, f, f, f` for table reads, schema creation, temporary tables, owner membership and elevated role attributes respectively.

```bash
psql -X -U "$DB_USER" -d "$DB_NAME" -c "
  SELECT has_table_privilege(current_user,'public.auth_passkeys','SELECT') AS can_read,
         has_schema_privilege(current_user,'public','CREATE') AS can_create,
         has_database_privilege(current_user,current_database(),'TEMPORARY') AS can_temp,
         pg_has_role(current_user,'gb_owner','MEMBER') AS is_owner,
         rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
           OR pg_has_role(current_user,'cloudsqlsuperuser','MEMBER') AS elevated
    FROM pg_roles WHERE rolname=current_user"
```

## 9. Create the Tasks queue and deploy the private parser

The API enqueues story runs. The Tasks worker checks the mounted cron secret on native deliveries. Keep API, queue and Scheduler in the same project. Render all workload environments again whenever the config changes. The binding comments in the render identify secrets supplied separately with `--set-secrets`.

```bash
render() {
  for component in api recap-job parser reader-build backup-job; do
    node scripts/install-config.mjs render --component "$component" --env-file "$cfg" \
      > ".private/$component.env"
  done
}
render
if absent tasks queues describe "$STORY_TASKS_QUEUE" --location="$GCP_REGION"; then
  gc tasks queues create "$STORY_TASKS_QUEUE" --location="$GCP_REGION"
fi
gc tasks queues add-iam-policy-binding "$STORY_TASKS_QUEUE" --location="$GCP_REGION" \
  --member="serviceAccount:$api_sa" --role=roles/cloudtasks.enqueuer --format=none

run_region=(--region="$GCP_REGION")
gc run deploy "$PDF_WORKER_SERVICE" "${run_region[@]}" --image="$parser_image" \
  --base-image="$parser_base" --service-account="$parser_sa" --no-allow-unauthenticated \
  --execution-environment=gen2 --concurrency=1 --memory=1Gi --timeout=120 \
  --env-vars-file=.private/parser.env
gc run services add-iam-policy-binding "$PDF_WORKER_SERVICE" "${run_region[@]}" \
  --member="serviceAccount:$api_sa" --role=roles/run.invoker --format=none
gc run services describe "$PDF_WORKER_SERVICE" "${run_region[@]}" --format='value(status.url)'
```

Copy the exact service URL into `PDF_WORKER_URL`. Validate and render again. Cloud Run admits the API's identity token at the parser. The parser needs network reachability from the API, with its IAM invoker check enabled. Before repeating a deploy, use `gc run services describe` and `get-iam-policy` on the same service to compare revision, identity and grants. Reuse a matching ready revision.

```bash
load_config
render
test "$PDF_WORKER_URL" = "$(gc run services describe "$PDF_WORKER_SERVICE" "${run_region[@]}" --format='value(status.url)')"
```

**Success check.** Expect `RUNNING` for the queue. The parser's policy grants invocation to the API identity only, with no public member. An unauthenticated request returns 403.

```bash
gc tasks queues describe "$STORY_TASKS_QUEUE" --location="$GCP_REGION" --format='value(state)'
gc run services get-iam-policy "$PDF_WORKER_SERVICE" "${run_region[@]}" --format='table(bindings)'
curl -sS -o /dev/null -w '%{http_code}\n' "$PDF_WORKER_URL/parse"
```

## 10. Deploy the recap job, backup job and API

The recap job's 80-minute deadline allows its 70-minute work budget and 75-minute lease to expire in order. Only the API can start it with execution overrides. The backup job has one task, its own identity and no SQL attachment or secret bindings. Give the backup Scheduler caller invocation on this job only. These deployment commands create or update definitions. On a rerun, describe the jobs first and skip matching definitions.

```bash
bindings="DB_PASSWORD=$db_secret:1,/etc/goodbrief-secrets/CRON_SECRET/value=$cron_secret:1"
gc run jobs deploy "$RECAP_JOB_NAME" "${run_region[@]}" --image="$tools_image" \
  --service-account="$recap_sa" --command=node --args=dist/scripts/runRecapJob.js \
  --env-vars-file=.private/recap-job.env --set-secrets="$bindings" \
  --set-cloudsql-instances="$CLOUD_SQL_CONNECTION_NAME" --tasks=1 --max-retries=0 --task-timeout=4800s
gc run jobs add-iam-policy-binding "$RECAP_JOB_NAME" "${run_region[@]}" \
  --member="serviceAccount:$api_sa" --role=roles/run.jobsExecutorWithOverrides --format=none
gc run jobs deploy "$backup" "${run_region[@]}" --image="$tools_image" \
  --service-account="$backup_sa" --command=node --args=dist/jobs/backup.js \
  --env-vars-file=.private/backup-job.env --tasks=1 --max-retries=0 --task-timeout=3600s
gc run jobs add-iam-policy-binding "$backup" "${run_region[@]}" \
  --member="serviceAccount:$backup_tick" --role=roles/run.invoker --format=none
```

Restrict API ingress to internal traffic and external load balancers. Public invocation at the Cloud Run IAM layer lets GoodBrief authenticate requests on the public API host. Keep the default service URL enabled so same-project Scheduler and Tasks can reach their authenticated routes. [Reader and API ingress](/self-host/reader-and-api-ingress/)

```bash
gc run deploy "$api" "${run_region[@]}" --image="$app_image" --service-account="$api_sa" \
  --execution-environment=gen2 --ingress=internal-and-cloud-load-balancing --allow-unauthenticated \
  --timeout=3600 --memory=1Gi --max-instances=3 --set-cloudsql-instances="$CLOUD_SQL_CONNECTION_NAME" \
  --env-vars-file=.private/api.env --set-secrets="$bindings"
gc run services describe "$api" "${run_region[@]}" --format='value(status.url)'
```

Copy this exact native HTTPS URL to `CLOUD_RUN_API_URL` in the private config. The public `API_BASE_URL` stays on your custom domain. Revalidate and apply the completed API environment before creating schedules. The image recipes set `NODE_ENV=production`.

```bash
load_config
render
test "$CLOUD_RUN_API_URL" = "$(gc run services describe "$api" "${run_region[@]}" --format='value(status.url)')"
gc run services update "$api" "${run_region[@]}" --env-vars-file=.private/api.env
```

**Success check.** Expect `Ready=True` for the API and both job definitions, with the intended identities and commands. Job readiness verifies the definition. Step 14 checks a completed execution.

```bash
gc run services describe "$api" "${run_region[@]}" \
  --format='yaml(status.conditions,spec.template.spec.serviceAccountName)'
for job in "$RECAP_JOB_NAME" "$backup"; do
  gc run jobs describe "$job" "${run_region[@]}" \
    --format='yaml(status.conditions,spec.template.spec.template.spec.serviceAccountName,spec.template.spec.template.spec.containers[0].args)'
done
```

## 11. Put the public API behind HTTPS

Reserve a global IPv4 address. Use a regional serverless NEG targeting the API, a global external managed backend without CDN, and an HTTPS frontend. Preserve Host and all paths, including `/.well-known/*`, `/oauth/*` and `/mcp`. The API checks the exact configured authority. [Google's serverless load balancer setup](https://cloud.google.com/load-balancing/docs/https/setup-global-ext-https-serverless)

```bash
ip_name=gb-api-ip
neg=gb-api-neg
backend=gb-api-backend
urlmap=gb-api-map
cert=gb-api-cert
proxy=gb-api-https
forward=gb-api-443
if absent compute addresses describe "$ip_name" --global; then
  gc compute addresses create "$ip_name" --global --ip-version=IPV4 --network-tier=PREMIUM
fi
if absent compute network-endpoint-groups describe "$neg" "${run_region[@]}"; then
  gc compute network-endpoint-groups create "$neg" "${run_region[@]}" \
    --network-endpoint-type=serverless --cloud-run-service="$api"
fi
if absent compute backend-services describe "$backend" --global; then
  gc compute backend-services create "$backend" --global --load-balancing-scheme=EXTERNAL_MANAGED \
    --protocol=HTTP --no-enable-cdn
fi
groups=$(gc compute backend-services describe "$backend" --global --format='value(backends[].group)')
neg_url=$(gc compute network-endpoint-groups describe "$neg" "${run_region[@]}" --format='value(selfLink)')
if [[ -z $groups ]]; then
  gc compute backend-services add-backend "$backend" --global --network-endpoint-group="$neg" \
    --network-endpoint-group-region="$GCP_REGION"
else
  test "$groups" = "$neg_url"
fi
if absent compute url-maps describe "$urlmap" --global; then
  gc compute url-maps create "$urlmap" --global --default-service="$backend"
fi
if absent compute ssl-certificates describe "$cert" --global; then
  gc compute ssl-certificates create "$cert" --global --domains="$api_host"
fi
if absent compute target-https-proxies describe "$proxy" --global; then
  gc compute target-https-proxies create "$proxy" --global --url-map="$urlmap" --ssl-certificates="$cert"
fi
if absent compute forwarding-rules describe "$forward" --global; then
  gc compute forwarding-rules create "$forward" --global --network-tier=PREMIUM \
    --load-balancing-scheme=EXTERNAL_MANAGED --address="$ip_name" --ports=443 --target-https-proxy="$proxy"
fi
gc compute addresses describe "$ip_name" --global --format='value(address)'
```

**Human step.** At your DNS provider, set the A record for the API host to the reserved address shown above. Check for conflicting A or AAAA records. Wait for the attached managed certificate to become `ACTIVE`. On rerun, inspect DNS, the forwarding rule and `managed.domainStatus` on the existing certificate before changing anything.

**Success check.** Expect `ACTIVE`, `true` for the public health response, and HTTP 404 for the native health URL when called from the public internet.

```bash
gc compute ssl-certificates describe "$cert" --global --format='value(managed.status)'
curl -fsS "$API_BASE_URL/health" | jq -e '.status == "ok"'
curl -sS -o /dev/null -w '%{http_code}\n' "$CLOUD_RUN_API_URL/health"
```

## 12. Build and publish the reader

Build with the rendered `reader-build` environment in a clean shell without inherited `VITE_*` overrides. Use an ignored Hosting directory so that the rendered `firebase.json` and its relative `dist` directory are together. The renderer reads the security headers from this exact Vite build. It keeps the SPA fallback separate from missing assets. [Hosting configuration](/self-host/reader-and-api-ingress/#reader-on-firebase-hosting)

```bash
npm ci --ignore-scripts
(cd api && npm ci --ignore-scripts)
node scripts/patch-braces.mjs --apply
node api/scripts/patch-storage-transport.mjs --apply
node --env-file=.private/reader-build.env node_modules/vite/bin/vite.js build
hosting=$(mktemp -d .private/hosting.XXXXXX)
cp -R dist "$hosting/dist"
node infra/firebase-hosting/render-config.mjs > "$hosting/firebase.json"
(cd "$hosting" && firebase deploy --only hosting --project "$GCP_PROJECT" --config firebase.json)
```

**Human step.** In Firebase Hosting, select the default site and add the reader's custom domain. At your DNS provider, publish the exact ownership and routing records Firebase shows. Wait for Hosting to show the domain connected and its certificate ready. Reuse the existing domain mapping on rerun. Rebuild and deploy only when the source or reader settings change.

**Success check.** The reader root and a deep link return HTTP 200, a missing asset returns 404 and the CSP names the public API origin.

```bash
for path in / /settings /assets/gb-install-missing.js; do
  curl -sS -o /dev/null -w '%{http_code}\n' "$APP_ORIGIN$path"
done
curl -fsSI "$APP_ORIGIN/" | grep -i '^content-security-policy:' | grep -F "$API_BASE_URL"
```

## 13. Schedule API work and the identity backup

Use one Scheduler location in the project and the install's civil time zone for all triggers. The following are example cadences for a new installation. The hourly feed, recap and story routes evaluate the application's own schedules. The pending-work routes process queued media and publications. Review the cadence and cost before enabling them. Use OIDC with the **native API origin alone** as the audience. The backup target is a Google API and takes OAuth. Keep a single daily backup trigger. [Scheduling time zone](/self-host/scheduling-time-zone/) · [Scheduler target authentication](https://cloud.google.com/scheduler/docs/http-target-auth)

```bash
location=(--location="$GCP_REGION")
while read -r name path schedule; do
  if absent scheduler jobs describe "$name" "${location[@]}"; then
    gc scheduler jobs create http "$name" "${location[@]}" --schedule="$schedule" \
      --time-zone="$SCHEDULE_TIME_ZONE" --uri="$CLOUD_RUN_API_URL$path" --http-method=POST \
      --oidc-service-account-email="$SCHEDULER_SERVICE_ACCOUNT" --oidc-token-audience="$CLOUD_RUN_API_URL" \
      --message-body='{}' --headers='Content-Type=application/json' --attempt-deadline=1800s
  fi
done <<'TICKS'
gb-feeds /api/feeds/sync-all 0 * * * *
gb-recaps /api/digests/generate 5 * * * *
gb-stories /api/stories/auto-enrich 10 * * * *
gb-podcasts /api/podcast/process-pending 20 * * * *
gb-publications /api/publications/process-pending 25 * * * *
gb-source-health /api/source-health/maintenance 30 2 * * *
gb-expire-signups /api/admin/expire-signups 45 2 * * *
TICKS
job_url="https://run.googleapis.com/v2/projects/$GCP_PROJECT/locations/$GCP_REGION/jobs/$backup:run"
if absent scheduler jobs describe gb-backup-daily "${location[@]}"; then
  gc scheduler jobs create http gb-backup-daily "${location[@]}" --schedule='15 3 * * *' \
    --time-zone="$SCHEDULE_TIME_ZONE" --uri="$job_url" --http-method=POST \
    --oauth-service-account-email="$backup_tick" --oauth-token-scope=https://www.googleapis.com/auth/cloud-platform \
    --headers='Content-Type=application/json' --message-body='{}'
fi
```

Check existing jobs by name, destination, identity, audience and time zone. Updating a schedule is an explicit operator change. Keep the recap worker lease inputs per execution. The API dispatches that job. The story task carries a scoped worker request with the cron bearer. Neither requires a separate Scheduler job for worker delivery.

**Success check.** Expect eight `ENABLED` jobs in the configured zone. Seven use the native URL and the expected OIDC identity and audience. Only `gb-backup-daily` uses OAuth and the Run job URL.

```bash
gc scheduler jobs list "${location[@]}" \
  --format='table(name.basename(),state,timeZone,httpTarget.uri,httpTarget.oidcToken.serviceAccountEmail,httpTarget.oidcToken.audience,httpTarget.oauthToken.serviceAccountEmail)'
```

## 14. Approve the first administrator and verify the installation

**Human step.** Sign up in the reader, verify the email through Firebase and return to the reader to create the pending profile. Confirm the intended UID in Firebase Authentication. Run promotion within the signup window from the trusted workstation with the proxy still running. Use operator ADC that can read and list users and update Firebase custom claims. The application database login has the required table privileges. The password stays in the process environment. The connection uses the runtime login through the loopback proxy.

```bash
(cd api && npm run build)
read -rp 'Verified first administrator UID: ' first_uid
(
  export DATABASE_URL="postgresql://$DB_USER@127.0.0.1:$PGPORT/$DB_NAME"
  PGPASSWORD=$(gc secrets versions access 1 --secret="$db_secret")
  export PGPASSWORD
  cd api
  node dist/scripts/promoteFirstAdmin.js --uid "$first_uid"
)
```

Expect `Administrator role, approval and Firebase claim verified.` Retry for the same account if Firebase claim propagation failed after the SQL transaction. If another admin exists, stop and review. [First administrator and later signups](/self-host/first-admin-and-mail/)

**Human step.** Sign out and back in. Use a second test account to check the full path.

1. Sign up and verify the second email. Confirm the account is pending. In the administrator's **Settings → Administration → Access**, approve that exact signup. Open the reader as the approved user.
2. In **Add Feed**, preview and follow a reachable RSS feed. Sync and open a saved item. Attach a small synthetic PDF containing a known phrase to that article, index it and find the phrase on the expected page. This exercises a signed upload and the private parser without paid OCR. [First feed](/start/first-source/) · [Document indexing](/processing/documents/)
3. In **Settings → Connections → AI assistants**, enable MCP, copy this installation's `/mcp` URL and connect a remote HTTP client. Complete browser consent with article-read scope. Run `list_tags` with `{"limit":1}` and expect a page from this account, including an empty page. [Connect a client](/mcp/connect/)
4. With the operator's approval, trigger the existing feed and backup schedules once. Wait for completion. A Scheduler success for the backup means only that Run accepted it. Before repeating, inspect last attempts and executions so a backup or paid feed check cannot overlap.

```bash
gc scheduler jobs run gb-feeds "${location[@]}"
gc scheduler jobs run gb-backup-daily "${location[@]}"
```

**Success check.** The account query returns one true value. Check a fresh `lastAttemptTime` and OK status (an empty status object also represents code zero) on both triggers. The latest backup execution should have a completion time and one successful task. With a separate recovery reader, verify today's directory object and both vault prefixes without downloading their contents. A retry can append another vault object.

```bash
psql -X -U "$DB_USER" -d "$DB_NAME" -v uid="$first_uid" <<'SQL'
SELECT p.approved AND EXISTS (SELECT FROM user_roles WHERE user_id=p.user_id AND role='admin')
  AS first_admin_approved FROM profiles p WHERE p.user_id=:'uid';
SQL
for name in gb-feeds gb-backup-daily; do
  gc scheduler jobs describe "$name" "${location[@]}" --format='yaml(lastAttemptTime,status)'
done
gc run jobs executions list --job="$backup" "${run_region[@]}" --limit=1 \
  --format='table(metadata.name,status.completionTime,status.succeededCount,status.failedCount)'
day=$(date -u +%F)
gc storage objects describe "gs://$STORAGE_BUCKET_BACKUPS/firebase-auth/$day.json" --format='value(generation)'
gc storage ls "gs://$STORAGE_BUCKET_RECOVERY_VAULT/firebase-auth/$day/" > /dev/null
gc storage ls "gs://$STORAGE_BUCKET_RECOVERY_VAULT/auth-recovery/$day/" > /dev/null
```

## Upgrade to a newer commit

Record the running image digests, reader release, current config and the commit used for the last schema change. Inspect existing backups. If a new backup is needed for this upgrade, run `gc sql backups create --instance="$instance"` once with approval. Verify its ID and successful completion with `gc sql backups list --instance="$instance" --format='table(id,status,endTime)'`. Review the new commit's schema and rollback instructions. Apply reviewed SQL changes as the schema owner before deploying code that depends on them. The full baseline is for fresh installs. In a clean checkout of the selected commit, copy the private config, validate it, build new images and repeat the workload and Hosting steps. Verify the public health, approval, PDF, Scheduler and MCP checks. Retain the previous compatible images and reader release until checks pass. [Database upgrades](/self-host/database-roles/#apply-a-schema-upgrade)

## Restore from backup

**Human step.** Choose a verified Cloud SQL backup and a separate empty recovery instance. Confirm its project and name before authorizing the restore, which replaces the target's contents. For a standard backup and two instances in this project, use:

```bash
read -rp 'Successful backup ID: ' backup_id
read -rp 'Empty recovery instance name: ' restore_instance
test -n "$restore_instance"
test "$restore_instance" != "$instance"
gc sql backups describe "$backup_id" --instance="$instance" --format='value(status)'
gc sql instances describe "$restore_instance" --format='value(connectionName,state)'
```

After confirming `SUCCESSFUL` and the intended target, run `gc sql backups restore "$backup_id" --backup-instance="$instance" --restore-instance="$restore_instance"` once. Validate the restored schema and runtime privileges through a proxy to the target using the read-only query in step 8. Recover application objects independently from protected bucket copies or retained versions. The identity job covers Firebase identities only. Use a separate operator with read access to the backup objects and decrypt access to the recovery key. In an empty, closed recovery project, follow the snapshot verification, SCRYPT import and MFA re-enrollment procedure. Reconcile deletions, bans, claims, factors, database ownership and approvals before enabling sign-in. Test a synthetic account, its owned records and a denied account before any traffic switch. [Identity restore rehearsal](/self-host/identity-backups/#rehearse-a-restore)

## Running this guide with a coding agent

Give the agent the guide and the path to the private install config. Ask it to read both, run the numbered steps in order and pass each read-only success check before advancing. Record the step, source commit, expected result and pass or fail in `install-progress.md` at the repo root. Both that file and `.private/` are gitignored. Keep secret values, tokens, signed URLs, user records and raw logs out of conversation and progress notes.

On resume, reload the config, recreate the earlier shell variables and helper definitions, and recheck the last passed step against the chosen project. Compare existing resources before creating anything. Stop at each **Human step** and tell the operator the exact console page, field, DNS record or hidden prompt to use, what to enter from their config and what result to confirm. Wait for confirmation. Ask before any costly or destructive operation, including paid job runs, policy replacement, password rotation and restoration. Never print a secret. Paste the [install prompt for coding agents](/self-host/install-prompt/) to begin. [Google Cloud installation tracker](https://github.com/goodbrief/goodbrief/issues/39)
