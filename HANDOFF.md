# Handoff

Main carries the phase-2 Google Cloud work for #39. Every new setting is
optional and defaults to the previous behaviour; the full list is in
docs-site self-host/deployment-settings.md.

- Resource names (#28), storage buckets (#30) and reader and API origins
  (#32). The reader build reads VITE_API_URL as a strict HTTPS origin and
  renders the CSP in _headers from it.
- First admin and mail (#29): api/src/scripts/promoteFirstAdmin.ts; signup
  mail is optional and admins can approve in the app when it is unset.
- Ingress (#33): API_INGRESS defaults to edge-worker; load-balancer mode
  and infra/firebase-hosting are for new installs.
- Database roles (#34): tools/db/roles.sql for a schema owner and a
  limited runtime role on fresh installs.
- Backups (#35): api/src/jobs/backup.ts; BACKUP_API_ENABLED keeps the
  existing route on by default.
- Time zone (#36): SCHEDULE_TIME_ZONE and VITE_SCHEDULE_TIME_ZONE default
  to Europe/Zurich for installation-wide jobs.

Branch gcp/issue-36-user (#36, layer-sensitive) adds a per-user time zone
in profiles.preferences (no schema change). It can be set in reader
settings and through MCP update_user_settings. Per-user recaps, stories,
metrics and displayed times use it; unset users keep today's behaviour.
Sender placeholder counts are unchanged in auth, digests and podcast.

Next (#39): #31 image build recipes, then the install guide (#37) and the
coding-agent install prompt (#38).
