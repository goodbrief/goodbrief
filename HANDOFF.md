# Handoff

Branch fix/listing-repin-set-based starts from main at 4a34897a (dompurify
3.5.1 and ws 8.23.1 in the root and api lockfiles).

Listing re-pin now reads the target definition once, materializes a search
projection per origin in the binding history, and applies one guarded set-based
update to changed records. Ordinary record writes keep the binding lock, origin
validation, and created-at immutability checks. Populated bindings whose
projections are already up to date still advance the listing cache revision.

The operator migration tools/db/migrations/adapter-listing-repin-fast.up.sql
follows adapter-listing-history, replaces trigger definitions with no backfill,
and keeps existing grants. It is reversible with adapter-listing-repin-fast.down.sql,
which restores the previous function and triggers. tools/dev/schema.sql mirrors
the upgrade. Fresh databases get the new function from the baseline. Apply the
up script as the schema owner before starting the API that includes this
commit. Changed-search speedup is about 1.3x; the 10-second statement budget
is unchanged.

Next: land this branch, then the landing-script cache fix, then pin the
resulting public commit. Apply the operator migration before that release
deploys the API.
