# Recap editions and module history

Apply the additive schema and migrate every existing profile before serving the edition-only API or running its recap worker. Keep an operator backup of the database before changing its schema.

## Up
Use the API version that includes all three new tables in its account-erasure inventory. An older API refuses account deletion when it finds an unrecognized owner table.

From the public checkout, run the following against the intended database using the operator's configured PostgreSQL connection. This extracts the complete, versioned SQL block from the baseline and applies it in one transaction.

```sh
sed -n '/^-- Recap module migration (additive)\./,/^-- End recap module migration\./p' tools/dev/schema.sql |
  psql -X --set ON_ERROR_STOP=on --single-transaction
```

### Convert remaining profiles

Run the migration entry point from the candidate API image as a standalone job while the previous API and recap worker still serve traffic. Use the application's database identity and connection settings. The job needs no seed, model key or mail provider. Set REVIEWED_DIGEST to the plan digest from the reviewed dry run. Pause legacy settings edits and account creation across the final verification and cutover.

```sh
node dist/scripts/migrateLegacyRecaps.js
node dist/scripts/migrateLegacyRecaps.js --apply --plan-digest "$REVIEWED_DIGEST"
node dist/scripts/migrateLegacyRecaps.js
```

The first command reads every profile with zero editions. Review the structural JSON, including schedules, delivery, widget counts and prompt diff lengths. All profiles with existing editions are skipped. The digest covers each candidate's identity and complete edition and module configuration. A changed cohort or configuration requires a fresh dry run. Each successful profile commits independently with migration revisions. If a later profile fails, preview the remaining cohort again before retrying. Deploy only after the final dry run returns an empty `accounts` array.

New profiles receive morning and evening editions with daily 07:00 and 17:00 schedules in their effective time zone. Missing saved email and deduplication flags mean off. Per-edition creation, prompt changes, schedules, pauses and delivery now use the edition and module services. The first edition listing or generation also provisions a missing configuration under the profile lock. Existing editions and previously published digests keep their saved contents.

### Per-profile import and widget repair

Use an authenticated owner session to preview the import with `POST /api/recap-modules/import-legacy` and `{"dry_run":true}`. Review the edition plans and prompt diffs before applying the same request with `dry_run` set to `false`. Repeated imports preserve editions that already exist, including later edits. Only the configured installation owner may supply an optional `seed` for section wording and edition defaults. Keep real seed files and prompt diffs outside public history.

For morning and evening editions, an enabled legacy extra becomes an enabled widget only when its selection matches saved weather locations or watchlist tickers. If the legacy watchlist is absent or empty, the markets module starts disabled. Its configuration uses the first nonempty list from saved `market_tickers`, seed tickers, and adapter defaults, so the owner can enable it later. Other editions keep imported widgets disabled because legacy generation only included these extras in daily recaps.

Imported snapshots use `after_body`. Weather precedes Markets after the recap text and its cited images, before email Sources.

For editions imported with header snapshots, build the API and preview the repair from the repository root using the operator's configured `PG*` connection settings.

```sh
npm --prefix api run build
node api/dist/scripts/repairRecapWidgetPlacement.js
```

The preview lists edition and module keys and reports counts. Add `--apply` to update version-one weather and markets headers whose only module revision is their migration creation. Each update records a revision that can be undone in edition history. Concurrent edits take precedence. The repair affects future recaps. Published snapshots retain their saved order.

Weather and markets each store a `widget_config.selection` mode. Import keeps a copy of the selected list for editing. A legacy “all” selection uses `shared`. A legacy list of location IDs or ticker symbols uses `explicit`, even if it selected every entry at import time.

Preview and generation resolve `shared` from the owner's current `weather.locations` or `market_watchlist.tickers`. Removing all entries from the shared list clears that widget's output. Older stored configs without a selection marker follow the same shared rule automatically. Forecast days, weather metrics and market timeframes remain edition settings.

An `explicit` widget uses its saved locations or tickers, including an empty list. Adding a widget with a manually chosen list or editing an edition's list creates an explicit selection. Editing only display options preserves the binding. To resume following the shared preferences, save the config with `selection` set to `shared`.

## Compatibility and down

The previous runtime switch is retired. To roll back application code, restore an edition-aware API and recap worker together and retain the edition tables. Profile preference snapshots do not track subsequent edition edits.

For a schema downgrade, first revert the application or stop all processes using the new tables, including settings endpoints. Export any required module settings and revisions. The following optional transaction deletes those records and removes digest snapshots.

```sql
BEGIN;
ALTER TABLE public.digests DROP COLUMN modules_snapshot;
DROP TABLE public.recap_module_revisions;
DROP TABLE public.recap_modules;
DROP TABLE public.recap_editions;
COMMIT;
```

To compare synthetic fixtures offline from the repository root, run the locked TypeScript loader. The command writes both complete prompts and a unified diff to standard output.

```sh
api/node_modules/.bin/tsx tools/recap/prompt-diff.mts \
  --settings settings.json --feeds feeds.json --pool pool.json --seed seed.json
```
