# Handoff

Main is at 8a6ecf89 plus this landing-script cache fix.

Root and api resolve dompurify 3.5.1 and transitive ws 8.23.1 (lockfiles
reviewed on 2026-12-07). Listing re-pin uses a set-based refresh; the operator
migration tools/db/migrations/adapter-listing-repin-fast.up.sql follows
adapter-listing-history, has no backfill, and rolls back with the matching
down script. Apply it as the schema owner before deploying the API.

The marketing page script URL carries a content hash of
site/open-source/landing.js, and site/_headers sets Cache-Control
public, max-age=0, must-revalidate on /, /home.html and the script so
returning browsers revalidate instead of keeping a four-hour cached copy.
After editing the script, run node scripts/sync-landing-script-query.mjs.
scripts/site.test.mjs checks the hash and those headers.

The enterprise-interest card, form and public mail route are unchanged.

Next: pin this public commit in a private release-prep PR. Apply the
operator migration before that release deploys the API. Do not approve or
dispatch the release from this checkpoint.
