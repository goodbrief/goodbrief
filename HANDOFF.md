# Handoff

Branch `fix/future-feed-dates` starts at `1c07989`. Commit `3489026` caps future feed dates. Commit `b119971` fixes publication time drift on repeat syncs.

RSS, Atom and YC Launches distinguish a parsed feed date from a fallback timestamp. A new item with a missing or invalid date gets the current time. An existing article keeps its stored publication time until the publisher supplies a usable date for that URL. A parsed future date is capped at the time of parsing. Feed previews continue to show a timestamp in all three cases.

The batch upsert uses the URLs with parsed dates to decide which rows qualify for a date correction. An undated row can still receive a hydration update while retaining its publication time. The existing guards on the body, excerpt, image and content source also apply during a date correction. Corrections take effect when an item reappears in the feed. The change requires no migration or backfill.

A regression test reproduced the drift on disposable PostgreSQL. With the fix, a second sync a day later kept both missing-date and invalid-date rows in place and wrote only the publisher correction in the same batch. The API and root suites passed with skips. Both typechecks and builds, the API startup check and the Markdown link check passed. Lint completed with warnings.

The branch is committed locally. PR review, CI, merge and release remain pending.
