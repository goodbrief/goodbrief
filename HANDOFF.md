# Handoff

State of main after the 5 December 2026 docs refresh (#87) and the adapter
port of 4 December 2026. This is not an application or API release.

The docs site, README, AGENTS.md and the install guide now match main: the
install prompt and Google Cloud guide, the 63-setting config contract
(installation time zone default Europe/Zurich; a private config-only layer
pinned to a public commit), adapters as data (definitions, authoring, the
27 helpers, and a worked synthetic car bulletin), and experimental
ADAPTER_ENGINE (off, shadow or on; default off). #82 remains open and is
not documented here.

Adapters as data (umbrella #65) are merged and off by default. Invalid
ADAPTER_ENGINE values fail closed. Shipped: A0 #66, A1 #71, A1.1 #78,
A2 #77, C1 #80, C2 #75/#79, C4 #83, C5 #76/#86, C6 #74 (test store only),
A3 #84, local end-to-end and pre-adapter-schema proof #85/#88. C3 was
dropped; the rate-table mortgage source was cut. Definitions stay data.
Owner-scoped; HTTPS only; activation needs an authenticated owner
confirmation.

Migrations `adapter-ingestion`, `adapter-records` and `adapter-authoring`
are in `tools/db/migrations` and `tools/dev/schema.sql` but are not
applied to any deployed database. Applying them, shadow runs and the A5
cutover are owner decisions. Operator copy is
`tools/db/copy-adapter-records.mts` and is never automatic.

Open: #61 (C6 Postgres store; blocked until an immutable created_at is
added to adapter_records), #60 (register the listing view), #63 (A4
comparison and calendar-bound shadow runs), #64 (A5 cutover).

Verify locally with disposable PostgreSQL and MCP_TEST_DATABASE_URL,
`npm --prefix api test`, the e2e suite under
`api/src/adapterEngine/testing/__tests__/`, and
`node scripts/verify-listing-view.mjs`. New test helpers stay under
`__tests__/`.

Earlier work still on main: phase-2 Google Cloud (#39), install guide
(#37), install prompt (#38), image recipes (#31), and the preferences
key save fix (#70).
