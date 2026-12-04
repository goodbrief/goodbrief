# Handoff

Main carries the Google Cloud configuration work for #39: resource names
(#28), storage buckets (#30) and reader and API origins (#32, including
the layer-sensitive mail and alert links) are optional settings whose
defaults equal the previous values. The reader build reads VITE_API_URL as
a strict origin and renders the CSP in _headers from it. All settings are
listed in docs-site self-host/deployment-settings.md.

Branch gcp/issue-36 (#36, layer-sensitive): the scheduling civil time zone is an install
setting: SCHEDULE_TIME_ZONE for the API and recap job and
VITE_SCHEDULE_TIME_ZONE for the reader build, both defaulting to
Europe/Zurich. Saved per-story zones still take precedence. Invalid zones
stop startup or the build with an error naming the setting. Sender
placeholders in digests and podcast routes are unchanged. Docs:
self-host/scheduling-time-zone.

Next (#39): the remaining phase-2 issues (first admin, ingress, database
roles, backup job, time zone), then the install guide (#37) and the
coding-agent install prompt (#38).
