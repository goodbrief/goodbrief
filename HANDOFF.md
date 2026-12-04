# Handoff

State of main after the adapter port of 4 December 2026. This is not a release.

## Adapters as data (umbrella #65)

Merged and **off by default** (`ADAPTER_ENGINE=off|shadow|on`, default `off`, in
`config/install.schema.json`; an invalid value fails closed naming the setting):

| Piece | PR |
| --- | --- |
| A0 baseline and recorded-input harness | #66 |
| A1 closed definition schema, offline engine, helper library | #71 |
| A1.1 gaps from a second classifieds source (layouts, parsers, envelope, statistics) | #78 |
| A2 opt-in ingestion: tables, store, worker, gate | #77 |
| C1 issue articles with child records, retry and incident policy, replay | #80 |
| C2 verified link resolver, plus canonical key from one redirect | #75, #79 |
| C4 typed record values, identity and observations, search exclusion, operator copy script | #83 |
| C5 listing view model, unregistered reader component, browser verification script | #76, #86 |
| C6 record service, routes and MCP tools (test store only) | #74 |
| A3 propose, test, confirm authoring with owner-session receipts, BYOK schema-only proposals | #84 |
| Local end-to-end parity test (gate off, shadow, on) and pre-adapter-schema proof | #85, #88 |

C3 (validator library) was dropped; the rate-table mortgage source was cut.

Rules that still apply: definitions are data, never executable code; owner scoped;
HTTPS only, exact origins, public addresses, no credentials; activation needs an
authenticated owner confirmation; agents propose and test only. Hard-to-express
logic belongs in named, typed, tested built-in helpers, not in definitions.

### Migrations (not applied to any deployed database)

`tools/db/migrations/adapter-ingestion`, `adapter-records`, `adapter-authoring`
(`.up.sql`, `.down.sql`, `-privileges.sql`), appended byte-for-byte to
`tools/dev/schema.sql`. They only create tables, indexes and grants (one
`ALTER TABLE` on a table created in the same file) and add foreign keys to
`feeds`, `articles` and `profiles`. `tools/db/roles.sql` guards the extra
grants so it runs on older baselines. Down scripts drop only the new objects.
Applying them, shadow runs on production data and the A5 cutover are owner
decisions. Operator copy: `tools/db/copy-adapter-records.mts` (dry run, apply,
rollback by binding); never run automatically.

### Open

- #61 C6: a PostgreSQL-backed record store and app mount. Blocked on a schema
  question: the C6 contract paginates by an immutable `created_at`, but
  `adapter_records` only has `observed_at` (it changes). Proposal: add an
  insert-time `created_at` with keyset indexes before the migration is applied.
- #60 C5: register the listing view in the app and feed it from stored records.
- #63 A4: comparison harness against recorded private inputs (private repo),
  then shadow runs on real inputs (calendar bound: at least 50 inputs and 100
  records over at least 14 days, every case covered).
- #64 A5 cutover and retirement of private adapter code and `compose.py`:
  maintainer step.

### How to verify locally

Disposable local PostgreSQL and `MCP_TEST_DATABASE_URL` (see
`docs/local-development.md`); `npm --prefix api test`; the end-to-end suite is
`api/src/adapterEngine/testing/__tests__/e2e.integration.test.ts`; the browser
check is `node scripts/verify-listing-view.mjs` (Playwright from the
environment). New test helpers go under `__tests__/` so the production image
build excludes them; the image build copies only `.ts` files.

## Earlier work still on main

Phase-2 Google Cloud work (#39), install guide (#37), coding-agent install
prompt (#38), image recipes (#31), and the preferences key save fix (#70).
Resource names, buckets, origins, ingress, database roles, backups and time
zone are as documented in the docs-site self-host pages.
