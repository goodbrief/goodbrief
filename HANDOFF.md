# Handoff

The erasure cleanup is based on public main at 8397f0a8. The private layer
drops the retired table in a manual schema step. That drop must precede
landing the public change. Ship the erasure and layer changes together.

Account erasure no longer lists the retired table. It discovers public
tables with a user_id column before deleting storage or issuing database
deletes. An unhandled table stops erasure at discovery. An installation
that still has the retired table will therefore refuse account deletion.
Historical dataset tables remain covered when present. The engine still
deletes child rows before their parents and relies on the existing
cascades for definition versions, proposals and budgets.

The coverage test compares the deletion order with the baseline schema.
It also checks the refusal for unknown tables and the engine ordering.
The focused erasure suite, local application suites, both typechecks and
builds passed. Lint completed with warnings. Database-backed suites run
in CI against a disposable database.

Recap editions continue to own scheduling, prompt composition, delivery
and widget placement. The migration command previews profiles with zero
editions and applies a reviewed plan digest. Disabling the last edition
pauses delivery.
