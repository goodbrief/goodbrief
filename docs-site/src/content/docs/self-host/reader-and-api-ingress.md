---
title: "Reader and API ingress"
description: "Serve the reader on Firebase Hosting and route API, OAuth and MCP traffic through a Google HTTPS load balancer."
answer: "Give the reader and API separate HTTPS origins. Set API_INGRESS to load-balancer on the API, restrict Cloud Run ingress, and keep the native service URL enabled for authenticated Scheduler and Tasks deliveries."
---

## Reader on Firebase Hosting

Connect the reader domain, for example `reader.example.com`, to Firebase Hosting. Set `APP_ORIGIN` on the API to the reader's HTTPS origin. Build the reader with `VITE_API_URL` set to the public API origin, for example `https://api.example.com`. Use that same value for `API_BASE_URL` on the API. [Deployment settings](/self-host/deployment-settings/)

The example in `infra/firebase-hosting/firebase.example.json` serves the root build's `dist/` directory. Existing files take precedence. Reader navigation falls back to `/index.html`, and a missing fingerprinted asset under `/assets/` returns a 404. The shell, deep links, `/sw.js` and `/manifest.webmanifest` revalidate on each request. Fingerprinted assets have a one-year immutable cache policy.

After building, run `node infra/firebase-hosting/render-config.mjs` from the repository root. Use its output as the Hosting configuration in your installation's root `firebase.json`. Repeat after changing the reader build or its API origin. The formatter reads `dist/_headers`, the Cloudflare Pages rules that Vite renders from `public/_headers`. It carries the security headers, CSP and reporting destinations into Firebase's JSON format. Firebase applies its own HSTS policy on default Hosting subdomains and honors the configured value on custom domains. [Firebase Hosting configuration](https://firebase.google.com/docs/hosting/full-config)

The reader serves `/.well-known/security.txt` as a static file. Confirm its reporting channel and policy apply to your installation, and renew the file before its `Expires` date.

## Public API on Cloud Run

1. Set `API_INGRESS=load-balancer` on the API service. Select **Internal** ingress and **Allow traffic from external Application Load Balancers** (`internal-and-cloud-load-balancing`). Keep the default service URL enabled. Allow unauthenticated invocation at the Cloud Run IAM layer for this API so its public endpoints and application-level bearer authentication work. Keep the parser private. [Cloud Run ingress](https://docs.cloud.google.com/run/docs/securing/ingress)
2. Create a global external Application Load Balancer with an HTTPS frontend, a reserved IP address and a Google-managed certificate for the API domain. Point the domain's DNS to that address. Attach a serverless network endpoint group (NEG) in the API's region targeting the API service. Route **all paths** for the exact API domain to it, preserving the host and path. The API paths include `/health`, `/api/*`, `/oauth/*`, `/.well-known/*` and `/mcp`. [Serverless NEG setup](https://docs.cloud.google.com/load-balancing/docs/https/setup-global-ext-https-serverless)
3. Keep Cloud CDN disabled on the API backend. Send browser and MCP calls straight to the API origin. A Firebase Hosting proxy rewrite would impose a 60-second deadline. The serverless NEG has a fixed 60-minute timeout. Set the Cloud Run API request timeout to 3600 seconds for long calls, leave streaming responses unbuffered, and account for the story task's 1800-second dispatch deadline. [Firebase Hosting timeout](https://firebase.google.com/docs/hosting/cloud-run) · [Serverless NEG limits](https://docs.cloud.google.com/load-balancing/docs/negs/serverless-neg-concepts) · [Cloud Run request timeout](https://docs.cloud.google.com/run/docs/configuring/request-timeout)

Cloud Run ingress blocks direct internet access to the native URL. Inside that boundary, the application checks the request authority against `API_BASE_URL` before serving public data or answering preflights. A host header alone cannot establish network provenance. Keep the load balancer connected directly to the serverless NEG and preserve its standard forwarding headers. Google appends the connecting peer's address and then the forwarding rule's address to `X-Forwarded-For`. Any earlier entries are caller-controlled. On the public host GoodBrief checks both final entries are IP addresses and takes the penultimate one for rate limits and audit. A client behind a proxy is counted by that proxy's address. A missing or malformed suffix shares the unknown-client limit and supplies no audit address. Forwarded host and Cloudflare headers have no authority in this mode. [Google load balancer request headers](https://docs.cloud.google.com/load-balancing/docs/https#target-proxies)

## Native Scheduler and Tasks deliveries

Set `CLOUD_RUN_API_URL` to the API's exact default HTTPS service URL. Use Scheduler and Tasks in the same project so Cloud Run admits their native requests as internal. Scheduler targets the authenticated API route with its existing Google-signed ID token, native audience and configured service-account identity. Cloud Tasks posts to `/api/stories/worker` with the existing `CRON_SECRET` bearer. Keep that secret mounted on the API. Each route enforces its usual authentication, including the Scheduler-only checks on administrative maintenance. Native public routes return 404. [Cloud Run internal sources](https://docs.cloud.google.com/run/docs/securing/ingress)

## Existing Worker installations

An unset or empty `API_INGRESS` selects `edge-worker`. This preserves `EDGE_GATE`, the `EDGE_TOKEN` mount, authenticated native calls and the legacy podcast feed redirect. Other ingress values fail startup with an error naming `API_INGRESS`. In `load-balancer` mode the host check is always active and the API requires only `CRON_SECRET` at secret preload. [Google Cloud architecture](/self-host/architecture/) · [Installation tracker](https://github.com/goodbrief/goodbrief/issues/39)
