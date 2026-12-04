# Handoff

Main carries the Google Cloud configuration work for #39: resource names
(#28), storage buckets (#30) and reader and API origins (#32, including
the layer-sensitive mail and alert links) are optional settings whose
defaults equal the previous values. The reader build reads VITE_API_URL as
a strict origin and renders the CSP in _headers from it. All settings are
listed in docs-site self-host/deployment-settings.md.

Branch gcp/issue-33 (#33): API_INGRESS selects the API ingress. Unset or
empty keeps edge-worker, today's EDGE_GATE behavior, secrets, client
address and podcast redirect. load-balancer checks the exact API_BASE_URL
authority, returns 404 for public routes on the native host, keeps
Scheduler and Tasks delivery and takes the client address from the load
balancer's X-Forwarded-For suffix. infra/firebase-hosting holds an example
Firebase Hosting config rendered from the same headers template. Docs:
self-host/reader-and-api-ingress.

Next (#39): the remaining phase-2 issues (first admin, ingress, database
roles, backup job, time zone), then the install guide (#37) and the
coding-agent install prompt (#38).
