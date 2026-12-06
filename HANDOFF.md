# Handoff

Main includes all three listing changes after 235ff1b. In 1d93b84, copied
listing links are checked against each listing's own canonical identity.
In 19d6dfb, copied sightings join the live listing history. At 87b787b,
the listing reader pages through that history, and adapter records can be
searched across the full collection.

The schema baseline in tools/dev/schema.sql includes the copy and listing
migrations. For an existing database, apply any missing recap migration
first, then copy-head, issue-copy, listing-pages and listing-history.
Apply the runtime grants as directed in docs/adapters.md before starting
the updated API or copy CLI. The same guide covers rollback.

CI on main passed at 87b787b. Privacy and dependency checks passed, as did
frontend lint, frontend and API typechecks, tests and builds. The API
suite ran with PostgreSQL 15. CI also built the API service, job and
managed parser images.

Dependabot PRs #15 and #16 remain open for separate review. The next step
for this handoff is maintainer review and fast-forward landing after PR
checks pass. The landing requires its parent to remain the tip of main.
