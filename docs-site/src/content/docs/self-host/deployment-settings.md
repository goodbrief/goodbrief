---
title: "Which Google Cloud names can I configure?"
description: "Optional API settings for the region, Cloud Tasks queue, recap job, Scheduler caller, parser service and storage buckets of a Google Cloud installation."
answer: "Optional settings select Google Cloud resources, including six physical storage buckets. Unset or empty settings use the defaults below. An invalid value stops the affected feature with an error that names the setting."
---

Set these environment variables on the API. Set the same `RECAP_JOB_NAME` on the recap job, so the job recognizes the name Cloud Run supplies in `CLOUD_RUN_JOB`. The API still needs `GCP_PROJECT`, `CLOUD_RUN_API_URL` and `PDF_WORKER_URL` for the features that use them.

| Setting | Default | Used for |
| --- | --- | --- |
| `GCP_REGION` | `europe-west6` | Location of the Cloud Tasks queue and the recap job, and the region in the numbered parser hostname. |
| `STORY_TASKS_QUEUE` | `goodbrief-stories` | Cloud Tasks queue that delivers story worker tasks to the API. |
| `RECAP_JOB_NAME` | `goodbrief-recap-worker` | Cloud Run job the API starts for recaps, and the exact name the job checks for itself. |
| `SCHEDULER_SERVICE_ACCOUNT` | `goodbrief-api@` followed by `<GCP_PROJECT>.iam.gserviceaccount.com` | The exact service-account email Cloud Scheduler tokens must carry. |
| `PDF_WORKER_SERVICE` | `goodbrief-parser` | Cloud Run service name that `PDF_WORKER_URL` must use. |

Values follow Google Cloud naming rules: a region such as `us-central1`, queue names of letters, digits and hyphens, Cloud Run names in lowercase letters, digits and hyphens, and a service-account email ending in `.iam.gserviceaccount.com`. Each value is checked when its feature runs. A Scheduler token from any other identity is rejected, and a parser URL for another service is not used.

## Storage buckets

For a new installation, choose globally unique names for all six buckets. Set the variables on the API and give the recap job the same bindings for the features it runs. Set `STORAGE_BUCKET_PARSER_INPUTS` on the parser service as well. Use private buckets with uniform bucket-level access and grant each service access only to the objects it needs.

| Setting | Default | Purpose | What to configure |
| --- | --- | --- | --- |
| `STORAGE_BUCKET_ATTACHMENTS` | `goodbrief-attachments` | Note and article attachments, publication PDFs, extracted files and cached images. | Permit the API to manage objects and sign uploads and downloads. Configure signed-upload CORS as described below. |
| `STORAGE_BUCKET_IMPORTS` | `goodbrief-imports` | Source documents for note and PDF imports. Setting this explicitly directs the `imports` upload alias here too. | Permit API upload, read and deletion under the owner's prefix. Browser uploads pass through the API. |
| `STORAGE_BUCKET_PARSER_INPUTS` | `goodbrief-parser-inputs` | Temporary PDFs staged by the API for the private parser. | Permit the API to create, sign for read and delete. The parser uses a five-minute capability for one object and needs no bucket IAM grant. |
| `STORAGE_BUCKET_AUDIO` | `goodbrief-podcast` | Recap audio written by the generator and served by the API. | Grant the generator write access and the API playback and account-erasure access. |
| `STORAGE_BUCKET_BACKUPS` | `goodbrief-backups` | Mutable daily identity directory exports. | Permit the API to write, list, read and scrub exports during account erasure. Configure a 365-day lifecycle. |
| `STORAGE_BUCKET_RECOVERY_VAULT` | `goodbrief-recovery-vault` | Append-only directory copies and encrypted authentication recovery snapshots. | Use a separate bucket with a seven-day lifecycle. Grant the runtime object creation only and keep recovery access separate. |

For direct article and publication uploads, allow the **exact reader origin** on the attachments bucket for `PUT`. Include `Content-Type`, `x-goog-content-length-range` and `x-goog-if-generation-match` in the CORS response headers so the browser preflight accepts the signed request.

GoodBrief accepts names of 3–63 characters using lowercase letters, digits, hyphens, underscores and dots. Start and end with a letter or digit. Avoid dotted IP addresses, the `goog` prefix and reserved Google names. Dotted names require domain ownership verification. [Cloud Storage bucket naming requirements](https://docs.cloud.google.com/storage/docs/buckets#naming)

**Existing installations.** Each nonempty setting above takes precedence. With it unset or empty, the previous lookups still apply:

- Note uploads, cached images and both storage proxy aliases use `GCS_BUCKET`. Publications and attachments extracted during import use `GCS_ATTACHMENTS_BUCKET`. Article attachments and account erasure try `GCS_ATTACHMENTS_BUCKET` then `GCS_BUCKET`.
- The import processor uses `GCS_IMPORTS_BUCKET`. Historically both `note-attachments` and `imports` used the note bucket at the proxy, even when the processor used a different bucket. Set `STORAGE_BUCKET_IMPORTS` to use the same physical bucket for import uploads, processing and erasure.
- The parser service also recognizes its existing `INPUT_BUCKET` variable. The API previously used the literal parser bucket.
- Changing a binding directs future reads and writes to the selected bucket. Plan any object move separately. Stored audio references in both `gs://` and `https://storage.googleapis.com/` form must name the selected audio bucket and the episode owner. Moving audio to another bucket also requires updating those references.

See the [Google Cloud setup tracker](https://github.com/goodbrief/goodbrief/issues/39) for the remaining self-hosting work.
