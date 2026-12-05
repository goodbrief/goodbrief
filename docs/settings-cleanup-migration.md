# Settings cleanup and rollback

Run the tool from the repository root with the locked API dependencies installed.
It uses the local PostgreSQL client environment (`PGDATABASE`, `PGHOST`, `PGPORT`
and `PGUSER`). Supply authentication through the normal database client configuration.
Keep backups in the database. Use a dedicated migration role with access to the
source tables and exclusive access to the `settings_cleanup` schema. The role needs
permission to create that schema. Schema owners and database superusers can read it.

## Inspect

Use PostgreSQL 15 or later and the audit's settings-keys.json path manifest. This transaction
is read-only. It counts owners once per path, including dynamic keys and array
elements, and reports the singleton timer and owner-bound story/feed disagreements.
JSON null counts as present. False and zero count as non-empty. For serialized
story schedules, only valid JSON objects contribute to path counts. Database
errors on stderr include the PostgreSQL SQLSTATE when available.

```sh
api/node_modules/.bin/tsx tools/settings-cleanup/run.mts up --dry-run --manifest "$AUDIT_MANIFEST"
```

## Apply

Use a reviewed copy first. Confirm retired clients have stopped writing `byok_only`,
`last_seen_digest_id` and the inherited `model_preferences.recap_signal_filter`.
Keep the prompt override. Use one UTC timestamp for the whole batch and keep it
for rollback. The tool requires both mutation flags and takes an advisory lock.

```sh
api/node_modules/.bin/tsx tools/settings-cleanup/run.mts up --batch "$BATCH_UTC" --apply --confirm
```

Each owner is planned, then checked again under row locks in one transaction.
Changes and guards are journaled in `settings_cleanup.preferences_key_backup`.
Keys encode relation, child primary key and path as JSON. Before/after envelopes
distinguish absence from JSON null. Migration of provider capability stores only
the two flags. Each committed owner can be skipped on a retry of the same batch.

The migration retains explicit canonical choices, including empty ticker lists.
It fills missing ticker types through the market chart lookup, normalizes complete
weather triples, copies the inverse capability flag, and fills missing feed and
story cadence aliases. It removes the retired per-story output-token limit. The old text of a changed story schedule is backed up
exactly. Review counts identify conflicting or unresolved paths without exposing
values. The restricted `settings_cleanup.preferences_key_review` queue records the
owner and key for local review, including unresolved symbols and conflicting
story/feed switches. Exit 2 means review is required. Successful independent paths may already
have been committed. Use a new batch for reviewed follow-up edits.

Populated legacy recap descriptions, model budgets, feed recap config, refreshed
site metadata, dataset metadata and the admin timer stay in place. The audit counts
story/feed projection conflicts for review. Make future changes through the owning
story. Recap edition/module import and its revision log have a separate lifecycle.

## Roll back

Quiesce writers to the affected fields. Roll back batches newest first.

```sh
api/node_modules/.bin/tsx tools/settings-cleanup/run.mts down --batch "$BATCH_UTC" --apply --confirm
```

A missing record or changed after-image leaves that entire owner untouched and
increments the conflict count. Review those records locally before retrying.
A successful rollback restores the previous leaves and any changed serialized
schedule, removes newly created empty ancestors and retains unrelated later edits.
The journal is retained for verification. Retire it under the operator's retention
policy after the rollback window closes. Browser-local history is outside this tool.
