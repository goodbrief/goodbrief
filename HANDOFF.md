# Handoff

Listing view gate (#60): the reader shows a **Listings** button in the header of
a newsletter (without a registered view) or crawler feed only when the owner-scoped
`/api/adapter-records/listings` probe returns a binding for that feed. The probe
runs once per reader session and returns IDs only. It is absent (404) with
`ADAPTER_ENGINE=off`, and any error or empty result leaves the UI unchanged.

State of main after the immutable `adapter_records.created_at` keyset, the
5 December 2026 docs refresh (#87), and the adapter port of 4 December 2026.
This is not an application or API release. #82 is merged.

Adapters as data (umbrella #65) are merged and off by default
(`ADAPTER_ENGINE` off, shadow or on; invalid values fail closed). Shipped:
A0 #66, A1 #71, A1.1 #78, A2 #77, C1 #80, C2 #75/#79, C4 #83, C5 #76/#86,
C6 #74 (test store only), A3 #84, end-to-end and pre-adapter proof #85/#88,
and the created_at keyset. C3 was dropped. Definitions stay data.

PostgreSQL sets `adapter_records.created_at` on insert. The pending C4
migration copies `observed_at` once for any existing local A2 rows; a
BEFORE UPDATE trigger rejects later changes. `listRecords` and the owner
and owner-plus-binding indexes page by descending `created_at` and `id`.
Observation history and listing views still use event time.

Account erasure covers all twelve adapter tables that have a user_id:
nine are deleted directly, and definition and profile cascades remove the
three the runtime role cannot delete (`userDeletion.ts`; a schema test keeps
the lists in step). The three adapter migrations are still not applied to any
deployed database. Operator copy (`tools/db/copy-adapter-records.mts`) is never
automatic.

Open: #61 (C6 Postgres store and app mount; the created_at schema blocker
is lifted), #60 (register the listing view), #63 (A4 comparison and
shadow runs), #64 (A5 cutover).

Verify with disposable PostgreSQL and MCP_TEST_DATABASE_URL,
`npm --prefix api test`, and `node scripts/verify-listing-view.mjs`.
New test helpers stay under `__tests__/`.

Earlier work still on main: phase-2 Google Cloud (#39), install guide
(#37), install prompt (#38), image recipes (#31), and #70.
