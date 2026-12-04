# Handoff

Main carries the Google Cloud configuration work for #39: resource names
(#28), storage buckets (#30) and reader and API origins (#32, including
the layer-sensitive mail and alert links) are optional settings whose
defaults equal the previous values. The reader build reads VITE_API_URL as
a strict origin and renders the CSP in _headers from it. All settings are
listed in docs-site self-host/deployment-settings.md.

Branch gcp/issue-29 (29): Branch gcp/issue-29 adds api/src/scripts/promoteFirstAdmin.ts (one-time first-admin command: verified account by email or UID, refuses if an admin exists unless --force, idempotent, audited) and makes signup mail optional: with RESEND_API_KEY and SIGNUP_APPROVAL_EMAIL set, mail is byte-identical; without them signups stay pending and admins approve in Settings > Administration > Users. Placeholder counts unchanged (auth.ts 2, rejectedSignup.ts 1). Docs: self-host/first-admin-and-mail.

Next (#39): the remaining phase-2 issues (first admin, ingress, database
roles, backup job, time zone), then the install guide (#37) and the
coding-agent install prompt (#38).
