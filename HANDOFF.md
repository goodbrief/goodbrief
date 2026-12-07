# Handoff

Main is at d79471c6.

Root and api resolve dompurify 3.5.1 and transitive ws 8.23.1 (lockfiles
reviewed on 2026-12-07). Listing re-pin uses a set-based refresh. The
operator migration tools/db/migrations/adapter-listing-repin-fast.up.sql
follows adapter-listing-history, has no backfill, and rolls back with the
matching down script.

The marketing page script URL carries a content hash of
site/open-source/landing.js, and site/_headers sets Cache-Control
public, max-age=0, must-revalidate on /, /home.html and the script.
After editing the script, run node scripts/sync-landing-script-query.mjs.
scripts/site.test.mjs checks the hash and those headers. site/ is the
only marketing-page source.

The enterprise-interest card, form and public mail route are in tree.
Doc ownership, the Markdown link check, and the recorded ruleset
(rebase only, admin bypass through a pull request) are in the docs.

Open work in this repo: issue #152 (retire one-off migration tools),
issue #39 (self-host install on a separate Google Cloud project), and
Dependabot #150 (minimatch and typescript-eslint; the application check
failed).

Next: those items. This checkpoint describes main; it is not a release
instruction.
