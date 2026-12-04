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

The load balancer is the supported public API entry point. The current production middleware still expects a trusted proxy credential for ordinary public requests. The Cloudflare Worker in `infra/edge-worker/` supplies it when forwarding to Cloud Run. Ingress, including the edge gate, is being made configurable for the load balancer. The same work covers fixed regions, queue, job and service names, the Scheduler identity, bucket names, remaining origin defaults and the scheduling time zone. [Google Cloud setup tracker](https://github.com/goodbrief/goodbrief/issues/39)

## Scheduled work

- **Cloud Scheduler** calls API routes for work such as feed sync and recap generation. The API verifies the Google-signed OIDC token, including its audience and the expected Scheduler service account, before accepting a scheduled tick.
- **Cloud Tasks** delivers story runs. The API records a run in PostgreSQL and enqueues an authenticated HTTP task. On delivery, the API’s story worker checks the stored run and claims a lease. PostgreSQL tracks progress and retries.
- **The Cloud Run recap job** handles recaps whose model needs more time than the API request allows. The API saves the request under a database lease and starts the job through the Cloud Run API. The job verifies the lease and runs the same generation code against saved progress. Shorter recaps run in the API request.

## Records and files

Cloud SQL for PostgreSQL holds account approvals, feeds, articles, recaps and run state. The API uses a PostgreSQL connection pool with Cloud SQL Unix socket support. The schema baseline is `tools/dev/schema.sql`.

| Cloud Storage purpose | Contents and access |
| --- | --- |
| Imports and attachments | Staged imports, note and article attachments, and publication originals. |
| Parser inputs | Temporary PDFs that the API deletes after processing. |
| Cached images | Source images served through the API’s public image route. |
| Generated audio | Private recap audio streamed through the API to the reader and podcast clients. |
| Identity backups and recovery | Account directory exports, including write-once copies, and separately encrypted credential-recovery snapshots from Firebase Authentication’s Identity Toolkit API. |

For article attachments, the API checks ownership and issues a short-lived signed upload URL. The client uploads directly to Cloud Storage, then asks the API to validate the bytes and save a private copy. For signed downloads, the API checks ownership before issuing a read URL. Note uploads can also pass through the API. With a Cloud Run service identity, the Storage library uses IAM Service Account Credentials to sign URLs.

For publication imports and attachment processing, the API calls the private parser service with a Google ID token for that service and a five-minute signed read URL for one input object. The parser can extract text, render pages or return a PDF slice within resource limits. Its identity needs no database access, provider keys or bucket-wide permissions. The separate PDF-to-note import sends the document to the user’s selected model for conversion to Markdown.

## Secrets and logs

- **Secret Manager** supplies mounted service credentials to Cloud Run. In production, `getSecret` reads only allowlisted names from those mounts and caches values briefly.
- **Cloud KMS** wraps the data keys that encrypt saved provider credentials. Each encrypted credential is bound to its owner and settings field. Authentication recovery snapshots use a separate KMS key with encrypt-only access for the API writer.
- **Cloud Logging** collects Cloud Run’s standard output and error streams. The API emits JSON startup events, and the recap job emits a JSON completion event. GoodBrief also records application errors in PostgreSQL for diagnostics and alerts. [Cloud Run logging](https://docs.cloud.google.com/run/docs/logging)

## Feature integrations

Users bring their own keys for Gemini or OpenRouter model calls, including Gemini research with Google Search grounding. Gemini, xAI and OpenRouter support speech generation and podcast transcription. X data reads, Bright Data retrieval and Firecrawl crawling also use the user’s credentials.

Resend handles outbound mail and inbound newsletter delivery. YouTube sources use the YouTube Data API for channel, playlist and video metadata, with a personal key or the configured service key. Google News can supply RSS feeds, and the reader loads fonts from Google Fonts.
