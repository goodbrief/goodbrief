# Handoff

Main carries the Google Cloud configuration work for #39: resource names
(#28), storage buckets (#30) and reader and API origins (#32, including
the layer-sensitive mail and alert links) are optional settings whose
defaults equal the previous values. The reader build reads VITE_API_URL as
a strict origin and renders the CSP in _headers from it. All settings are
listed in docs-site self-host/deployment-settings.md.

Branch gcp/issue-35 (#35): the identity backup can run as its own job,
node dist/jobs/backup.js, sharing the exporter with the existing Scheduler
route. BACKUP_API_ENABLED (default on) lets an installation turn the API
route off once the job runs; unset, empty or true keep today's route,
response and audit. Account-erasure scrubbing stays in the API. Docs:
self-host/identity-backups.

Next (#39): the remaining phase-2 issues (first admin, ingress, database
roles, backup job, time zone), then the install guide (#37) and the
coding-agent install prompt (#38).
