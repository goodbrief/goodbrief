# Recap editions and module history

Apply the additive schema before running the updated API. Profiles with no editions continue using their existing recap preferences. Keep an operator backup of the database before changing its schema.

## Up
Use the API version that includes all three new tables in its account-erasure inventory. An older API refuses account deletion when it finds an unrecognized owner table.

From the public checkout, run the following against the intended database using the operator's configured PostgreSQL connection. This extracts the complete, versioned SQL block from the baseline and applies it in one transaction.

```sh
sed -n '/^-- Recap module migration (additive)\./,/^-- End recap module migration\./p' tools/dev/schema.sql |
  psql -X --set ON_ERROR_STOP=on --single-transaction
```

Use an authenticated owner session to preview the import with `POST /api/recap-modules/import-legacy` and `{"dry_run":true}`. Review the edition plans and prompt diffs before applying the same request with `dry_run` set to `false`. Repeated imports preserve editions that already exist, including later edits. An optional `seed` supplies local section wording and edition defaults. Keep real seed files and prompt diffs outside public history.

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

Set `RECAP_MODULES=off` on both the API and the background recap worker to resume generation from legacy preferences. This switch preserves the edition, module and revision records.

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
