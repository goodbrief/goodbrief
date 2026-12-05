# Handoff

Branch harden/migration-index-privileges starts at 5015861 on main.

Both signup decision migrations keep the profile changes in one transaction.
An index permission error emits an operator notice. Other errors still roll
back the migration. The runbook includes the index statement for each schema.
The API uses equality lookups and conditional writes for signup decisions.

PostgreSQL 17 tests covered upgrade, rollback and upgrade again as a table
owner with and without schema CREATE. Both deferred index statements worked
on repeat. A separate index error rolled back each migration.

Both builds and typechecks passed. Lint reported 44 warnings and zero errors.
The focused API tests passed all 27 cases. The full API suite passed 2,569
with one skipped. The reader suite passed 427 with five skipped.
The pull request tracks CI and awaits maintainer review.
