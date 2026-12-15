---
title: "Which deployment settings can I configure?"
description: "Configure Google Cloud resource names, storage buckets, reader and API origins, passkey identity and browser security headers."
answer: "The API reads Google Cloud resource names, storage buckets and public origins from its environment. The reader takes its public API origin at build time. Choose resource names for your own installation. An invalid value stops the affected feature with an error that names the setting."
---

Set these environment variables on the API. Set the same `RECAP_JOB_NAME` on the recap job, so the job recognizes the name Cloud Run supplies in `CLOUD_RUN_JOB`. The API still needs `GCP_PROJECT`, `CLOUD_RUN_API_URL` and `PDF_WORKER_URL` for the features that use them.

| Setting | Example | Used for |
| --- | --- | --- |
| `GCP_REGION` | `us-central1` | Location of the Cloud Tasks queue and the recap job, and the region in the numbered parser hostname. |
| `STORY_TASKS_QUEUE` | `example-stories` | Cloud Tasks queue that delivers story worker tasks to the API. |
| `RECAP_JOB_NAME` | `example-recap` | Cloud Run job the API starts for recaps, and the exact name the job checks for itself. |
| `SCHEDULER_SERVICE_ACCOUNT` | `<scheduler-account>@<project-id>.iam.gserviceaccount.com` | The exact service-account email Cloud Scheduler tokens must carry. |
| `PDF_WORKER_SERVICE` | `example-parser` | Cloud Run service name that `PDF_WORKER_URL` must use. |

Values follow Google Cloud naming rules: a region such as `us-central1`, queue names of letters, digits and hyphens, Cloud Run names in lowercase letters, digits and hyphens, and a service-account email ending in `.iam.gserviceaccount.com`. Each value is checked when its feature runs. A Scheduler token from any other identity is rejected, and a parser URL for another service is not used.

## Storage buckets

Replace the six example bucket names with globally unique names for your installation. Set the variables on the API and give the recap job the same bindings for the features it runs. Set `STORAGE_BUCKET_PARSER_INPUTS` on the parser service as well. Use private buckets with uniform bucket-level access and grant each service access only to the objects it needs.

| Setting | Example | Purpose | What to configure |
| --- | --- | --- | --- |
| `STORAGE_BUCKET_ATTACHMENTS` | `example-project-attachments` | Note and article attachments, publication PDFs, extracted files and cached images. | Permit the API to manage objects and sign uploads and downloads. Configure signed-upload CORS as described below. |
| `STORAGE_BUCKET_IMPORTS` | `example-project-imports` | Source documents for note and PDF imports. Setting this explicitly directs the `imports` upload alias here too. | Permit API upload, read and deletion under the owner's prefix. Browser uploads pass through the API. |
| `STORAGE_BUCKET_PARSER_INPUTS` | `example-project-parser-inputs` | Temporary PDFs staged by the API for the private parser. | Permit the API to create, sign for read and delete. The parser uses a five-minute capability for one object and needs no bucket IAM grant. |
| `STORAGE_BUCKET_AUDIO` | `example-project-audio` | Recap audio written by the generator and delivered via short-lived API-signed read URLs. | Grant the generator write access and the API read-signing and account-erasure access. |
| `STORAGE_BUCKET_BACKUPS` | `example-project-backups` | Mutable daily identity directory exports. | Permit the API to write, list, read and scrub exports during account erasure. Configure a 365-day lifecycle. |
| `STORAGE_BUCKET_RECOVERY_VAULT` | `example-project-vault` | Append-only directory copies and encrypted authentication recovery snapshots. | Use a separate bucket with a seven-day lifecycle. Grant the runtime object creation only and keep recovery access separate. |

For direct article and publication uploads, allow the **exact reader origin** on the attachments bucket for `PUT`. Include `Content-Type`, `x-goog-content-length-range` and `x-goog-if-generation-match` in the CORS response headers so the browser preflight accepts the signed request.

GoodBrief accepts names of 3–63 characters using lowercase letters, digits, hyphens, underscores and dots. Start and end with a letter or digit. Avoid dotted IP addresses, the `goog` prefix and reserved Google names. Dotted names require domain ownership verification. [Cloud Storage bucket naming requirements](https://docs.cloud.google.com/storage/docs/buckets#naming)

**Existing installations.** To inspect effective defaults for your checkout, use the [install-config print command](/self-host/install-config/#check-and-inspect-settings). Each nonempty setting above takes precedence. With it unset or empty, the previous lookups still apply:

- Note uploads, cached images and both storage proxy aliases use `GCS_BUCKET`. Publications and attachments extracted during import use `GCS_ATTACHMENTS_BUCKET`. Article attachments and account erasure try `GCS_ATTACHMENTS_BUCKET` then `GCS_BUCKET`.
- The import processor uses `GCS_IMPORTS_BUCKET`. Historically both `note-attachments` and `imports` used the note bucket at the proxy, even when the processor used a different bucket. Set `STORAGE_BUCKET_IMPORTS` to use the same physical bucket for import uploads, processing and erasure.
- The parser service also recognizes its existing `INPUT_BUCKET` variable. The API previously used the literal parser bucket.
- Changing a binding directs future reads and writes to the selected bucket. Plan any object move separately. Stored audio references in both `gs://` and `https://storage.googleapis.com/` form must name the selected audio bucket and the episode owner. Moving audio to another bucket also requires updating those references.

## Origins

Set the reader and API addresses on the API service and on jobs that generate links. Supply the browser API address when building the static reader. An origin contains a scheme, a hostname and an optional port. Use HTTPS for hosted origins. A trailing slash is optional. Paths, credentials, wildcards, queries and fragments are rejected. An empty value has the same effect as an unset value. [Google Cloud architecture](/self-host/architecture/)

| Setting | Default | What it controls | Who sets it |
| --- | --- | --- | --- |
| `APP_ORIGIN` | Existing hosted reader. Local MCP and attachment links use `http://localhost:8080`. | Primary reader for API CORS, passkeys, CSP reports, research citations, mail and alert links, podcast channel and artwork links, and provider attribution. | Every installation with its own reader, for example `https://reader.example.com`. |
| `ADDITIONAL_READER_ORIGINS` | Empty | Comma-separated exact HTTPS origins for API CORS and CSP reports. Only listed origins within the RP domain can also use passkeys. | Operators with reader aliases. The primary origin is always included. |
| `WEBAUTHN_RP_ID` | Primary reader hostname | Passkey relying party. To keep an existing parent-domain RP after a reader move, include the HTTPS origin of that exact RP host in the reader list. Passkeys stay bound to the RP under which they were registered. | Operators retaining an existing RP on the reader's parent domain. The local Firebase Auth emulator uses its separate localhost RP and two local origins. |
| `API_BASE_URL` | Required at API startup in production. The local API defaults to `http://localhost:<PORT>` (port 8080 by default). Standalone podcast and image generators historically default to the hosted public API. | Public API, OAuth issuer, podcast feed, enclosures, new image links and CSP resource classification. | Every hosted installation, for example `https://api.example.com`. |
| `PUBLIC_API_BASE` | `API_BASE_URL` for image links | Existing override for newly generated cached-image URLs. The object key and previously stored URLs are preserved. | Operators serving the public cached-image route on another origin. |
| `CLOUD_RUN_API_URL` | No default | Native service URL used by Scheduler and Cloud Tasks. For saved podcast subscriptions, its exact Cloud Run hostname can return the fixed public feed redirect. The two historical native hostname formats still work. | Operators using those services or repairing subscriptions to a renamed native service. |
| `MARKETING_ORIGIN` | Hosted marketing site (`https://goodbrief.co`) | Exact origin allowed for cross-origin enterprise interest form submissions (`POST /api/public/enterprise-interest`). Global API CORS and WebAuthn origins are unaffected. | Operators hosting their own marketing site on a different origin, for example `https://www.example.com`. |
| `VITE_API_URL` | Same-origin browser requests. The built security headers retain the historical hosted API destination when unset. | Browser API calls, the API entry in CSP `connect-src`, and both browser CSP reporting endpoints. | Set at reader build time to the same public origin as `API_BASE_URL`. Local development supports loopback HTTP. |

The standalone edge Worker's preflight allowlist is compiled into its script. Operators using that Worker must align its exact reader origins separately. Changing the API environment or the example JSON alone does not update a running Worker.

See the [Google Cloud setup tracker](https://github.com/goodbrief/goodbrief/issues/39) for the remaining self-hosting work.

See [Identity backups](/self-host/identity-backups/) for backup API route settings.

See [Scheduling time zone](/self-host/scheduling-time-zone/) for scheduling time zone settings.

See [Reader and API ingress](/self-host/reader-and-api-ingress/) for ingress settings.

See [How do I keep my installation's settings in one config?](/self-host/install-config/) for install configuration settings.
