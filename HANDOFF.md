# Handoff

Branch: `fix/story-partial-results` (base `origin/main` at `f52c5d3`), for issue #201. Pushed for review; not merged.

## What changed

- A followed-story report that passes citation validation but returns `complete=false` is recorded as a partial result instead of failing with `research_incomplete`, once no further coverage repair will run. Scheduled web checks still get one coverage repair first.
- A coverage-repair search that finds no new evidence or is skipped by the time reserve continues to the report stage instead of failing.
- A partial result must meet the content requirements of a completed report; otherwise it still fails.
- The server adds a partial-check notice to the report and understanding, prefixes the reason of a non-material partial check, stores `coverage.research_partial`, and records no new milestones from a partial result. The publication rule is unchanged.
- Activity labels a quiet partial check "Partial check" instead of "No material change".
- The report prompt asks for the full report with unverified rows marked. Citation validation is unchanged.
- Updated the followed-stories docs, changelog and landing page copy.

## Verified state

Typechecks, the full API suite with PostgreSQL, the frontend suite, lint, builds, link check and privacy scan pass locally. CI runs on the pull request.

## Next step and blockers

Review the pull request and wait for CI. Merging needs the maintainer's approval.
