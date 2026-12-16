---
title: "How is GoodBrief built on Google Cloud?"
description: "Follow a reader request, a scheduled run and a PDF through GoodBrief’s supported Google Cloud architecture."
answer: "Firebase Hosting serves the static reader. A Google HTTPS load balancer routes public API requests to Cloud Run, where the API, a private PDF parser and a recap job run as separate workloads. Cloud SQL stores the library and work in progress, and Cloud Storage holds the files."
---

```mermaid
flowchart TD
  Browser -->|load reader| Hosting[Firebase Hosting]
  Browser -->|sign in| Auth[Firebase Authentication]
  Browser -->|API requests| LB[Google HTTPS load balancer]
  MCP[MCP client] -->|OAuth access token| LB
  LB --> API[Cloud Run API service]
  Scheduler[Cloud Scheduler] -->|OIDC tick| API
  API -->|enqueue story| Tasks[Cloud Tasks]
  Tasks -->|deliver story run| API
  API -->|start long recap| Job[Cloud Run recap job]
  API --> SQL[Cloud SQL for PostgreSQL]
  Job -->|read lease and save progress| SQL
  API --> Storage[Cloud Storage]
  Browser -->|signed file transfer| Storage
  API -->|ID token and signed input URL| Parser[Cloud Run PDF parser]
  Parser -->|read one temporary PDF| Storage
  Secrets[Secret Manager] -->|mounted secrets| API
  API -->|protect credentials| KMS[Cloud KMS]
  API -->|container logs| Logs[Cloud Logging]
  Job -->|container logs| Logs
```

## Reader and API requests

The browser loads the static Vite build from Firebase Hosting and signs in with Firebase Authentication. The reader’s HTTP client sends the Firebase ID token with requests to the Cloud Run API service. Its Hono routes verify the token with Firebase Admin, check email verification and account approval for protected user data, and enforce multi-factor authentication for enrolled accounts.

MCP clients use the same public API origin. The user approves the connection in the reader. The client exchanges an OAuth authorization code using PKCE and calls the MCP endpoint with an access token limited to the granted scopes. [MCP connection guide](/mcp/connect/)

Set `API_INGRESS=load-balancer` for the installation in the guide. Cloud Run restricts ingress to internal traffic and external load balancers. GoodBrief checks the configured public authority and authenticates native Scheduler and Tasks requests separately. An unset or empty setting selects the legacy `edge-worker` mode. [Ingress configuration](/self-host/reader-and-api-ingress/) · [Deployment settings](/self-host/deployment-settings/)

## Scheduled work

- **Cloud Scheduler** calls API routes for work such as feed sync and recap generation. The API verifies the Google-signed OIDC token, including its audience and the expected Scheduler service account, before accepting a scheduled tick.
- **Cloud Tasks** delivers story runs. The API records a run in PostgreSQL and enqueues an authenticated HTTP task. On delivery, the API’s story worker checks the stored run and claims a lease. PostgreSQL tracks progress and retries.
- **The Cloud Run recap job** handles recaps and discussion audio episodes whose model uses the long reasoning budget and needs more time than the API request allows. The API saves the request under a database lease and starts the job through the Cloud Run API. The job verifies the owned queued lease and runs the same generation code against saved progress. Shorter recaps, standard-budget discussions and read-aloud audio run in the API request.

## Records and files

On-demand audio uses the same edition configuration and revision service as the recap editor. The API claims a lease per digest and format in `recap_audio` (31 minutes for read-aloud, 75 minutes for discussion, renewed during active generation). Discussion adds a structured script and grounding review, and queues to the existing Cloud Run recap job when the script model uses the long reasoning budget. Both formats append speech segments to a private temporary file and upload the finished recording in 8 MiB chunks. Allow space for up to 192 MiB of audio plus a WAV header per active recording. The [Cloud Run writable filesystem](https://docs.cloud.google.com/run/docs/container-contract#file_system) counts toward instance memory. If a worker exits without saving, status reads report a retryable failure once the last lease expires. The lease fences publication and failure updates. The podcast route signs the private object after checking the episode proof and account. For existing databases, follow `tools/db/migrations/recap-audio-plain-tts.md` before upgrading the API and worker.

Cloud SQL for PostgreSQL holds account approvals, feeds, articles, recaps and run state. The API uses a PostgreSQL connection pool with Cloud SQL Unix socket support. The schema baseline is `tools/dev/schema.sql`.

| Cloud Storage purpose | Contents and access |
| --- | --- |
| Imports and attachments | Staged imports, note and article attachments, and publication originals. |
| Parser inputs | Temporary PDFs that the API deletes after processing. |
| Cached images | Source images served through the API’s public image route. |
| Generated audio | Private recap audio in Cloud Storage; after checking the episode capability, the API redirects podcast clients to a short-lived signed read URL. |
| Identity backups and recovery | Account directory exports, including write-once copies, and separately encrypted credential-recovery snapshots from Firebase Authentication’s Identity Toolkit API. |

For article attachments, the API checks ownership and issues a short-lived signed upload URL. The client uploads directly to Cloud Storage, then asks the API to validate the bytes and save a private copy. For signed downloads, the API checks ownership before issuing a read URL. Note uploads can also pass through the API. With a Cloud Run service identity, the Storage library uses IAM Service Account Credentials to sign URLs.

For publication imports and attachment processing, the API calls the private parser service with a Google ID token for that service and a five-minute signed read URL for one input object. The parser can extract text, render pages or return a PDF slice within resource limits. Its identity needs no database access, provider keys or bucket-wide permissions. The separate PDF-to-note import sends the document to the user’s selected model for conversion to Markdown.

## Secrets and logs

- **Secret Manager** supplies mounted service credentials to Cloud Run. In production, `getSecret` reads only allowlisted names from those mounts and caches values briefly.
- **Cloud KMS** wraps the data keys that encrypt saved provider credentials. Each encrypted credential is bound to its owner and settings field. Authentication recovery snapshots use a separate KMS key. Grant encrypt-only access to the backup writer. The install guide uses a dedicated job identity for this work.
- **Cloud Logging** collects Cloud Run’s standard output and error streams. The API emits JSON startup events, and the recap job emits a JSON completion event. GoodBrief also records application errors in PostgreSQL for diagnostics and alerts. [Cloud Run logging](https://docs.cloud.google.com/run/docs/logging)

## Feature integrations

Users bring their own keys for Gemini or OpenRouter model calls, including Gemini research with Google Search grounding. Gemini, xAI and OpenRouter support speech generation and podcast transcription. X data reads, Bright Data retrieval and Firecrawl crawling also use the user’s credentials.

Resend handles outbound mail and inbound newsletter delivery. YouTube sources use the YouTube Data API for channel, playlist and video metadata, with a personal key or the configured service key. Google News can supply RSS feeds, and the reader loads fonts from Google Fonts.
