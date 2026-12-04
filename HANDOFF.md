# Handoff

Main carries the Google Cloud configuration work for #39. Region, queue,
recap job, Scheduler caller and parser service names (#28) and the six
storage bucket names (#30) are optional API settings whose defaults equal
the previous literals. Changing a bucket binding does not move objects.

Reader and API origins (#32) come from settings. publicOrigins.ts validates APP_ORIGIN, API_BASE_URL and
PUBLIC_API_BASE and adds ADDITIONAL_READER_ORIGINS and WEBAUTHN_RP_ID.
CORS, passkeys, CSP reports, podcast, image and research links use them.
The reader build reads VITE_API_URL as a strict origin and renders the CSP
in _headers from it. Defaults keep the previous hosted values, proven by
tests including the built headers.

Branch gcp/issue-32 (layer-sensitive) moves the reader links in the seven
mail, alert and podcast files to readerOrigin(); the @example.com sender
placeholders and their counts are unchanged. Default links render as
before. The edge Worker keeps a compiled preflight list (documented).

All settings are listed in docs-site self-host/deployment-settings.md.
Next (#39): first-admin command, ingress, database roles, backup job,
time-zone setting, then the install guide and the agent install prompt.
