---
title: "Which Google Cloud names can I configure?"
description: "Optional API settings for the region, Cloud Tasks queue, recap job, Scheduler caller and parser service of a Google Cloud installation."
answer: "Five optional API settings name the region, story queue, recap job, Scheduler caller and parser service. Unset or empty settings use the defaults below. An invalid value stops the affected feature with an error that names the setting."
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

These settings are part of making GoodBrief installable on your own Google Cloud project ([issue #39](https://github.com/goodbrief/goodbrief/issues/39)). Bucket names, origins and the scheduling time zone follow in later changes.
