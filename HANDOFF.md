# Handoff

Main carries the Google Cloud configuration work for #39: resource names
(#28), storage buckets (#30) and reader and API origins (#32, including
the layer-sensitive mail and alert links) are optional settings whose
defaults equal the previous values. The reader build reads VITE_API_URL as
a strict origin and renders the CSP in _headers from it. All settings are
listed in docs-site self-host/deployment-settings.md.

Branch gcp/issue-34 (#34): tools/db/roles.sql lets an operator create a schema owner
and a limited runtime role for a fresh install; the runtime role gets table
DML, sequence use and function execution only. Integration tests prove the
runtime role runs the app's queries and is denied DDL. Existing
installations and the API's connection settings are unchanged; the schema
baseline is not edited. Docs: self-host/database-roles.

Next (#39): the remaining phase-2 issues (first admin, ingress, database
roles, backup job, time zone), then the install guide (#37) and the
coding-agent install prompt (#38).
