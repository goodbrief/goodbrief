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
  to Europe/Zurich for installation-wide jobs. Each user can override it
  with time_zone in profiles.preferences (reader settings or MCP
  update_user_settings); users without one keep today's behaviour.
- Install config: config/install.schema.json, config/install.example.env
  and scripts/install-config.mjs validate one install config file
  (docs-site self-host/install-config).
- Images (#31): infra/images/api/Dockerfile (targets app and tools) and
  infra/images/parser/Dockerfile (GOOGLE_RUNTIME_IMAGE chosen per region),
  built without credentials by .github/workflows/images.yml. Production
  keeps its own recipes; api/ and parser/ Dockerfiles are unchanged.

- Install guide (#37): docs-site self-host/install-guide, 14 ordered
  steps, each ending with a read-only success check; Human steps mark
  billing, Firebase console, passwords, DNS and certificate waits. Agents
  log progress in the gitignored /install-progress.md.
- Install prompt (#38): docs-site self-host/install-prompt, a
  ready-to-paste prompt for coding agents that follows the guide, handles
  common failures and resumes from /install-progress.md.

Next (#39): a rehearsal on a new project (needs a billed test project and
a test domain from the maintainer).
