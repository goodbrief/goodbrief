# Handoff

Branch: `fix/story-citation-normalisation` (base `origin/main` at `a7701b9`, fix commit `0cc6b05`, local only).

## What changed

- Added story citation normalisation in `api/src/lib/storyEvidence.ts` before validation: `evidence:ID` citations, normalised raw URLs, selected library links, grounding redirects, unambiguous publisher URLs for unresolved grounding redirects, titles, angle destinations, reference definitions, footnotes, and autolinks map to canonical evidence URLs; unmatched links, unknown IDs, unsafe schemes, bare `www.` mentions, and leftover `evidence:` text become plain text.
- Kept `validateResearchResult` rejecting raw HTML, unverified links, and completed reports left with no valid citation.
- Saved bounded, sanitized `operator_diagnostics` in `story_runs.result` on validation failure, excluded from runs API, `safeDiagnostics`, alerts, and MCP `story_run` reads.
- Classified provider HTTP 429 errors as `quota` rather than `credentials` in story health recording and `retryableStoryFailure` without changing SQL.
- Updated `docs-site/src/content/docs/decisions/story-citations.md` and `docs-site/src/content/docs/changelog.md`.

## Verified state

API and root typechecks, unit tests, lint, builds, Markdown link check, and privacy scan pass locally; DB integration tests skip without a local test database.

## Decisions and open issues

Left `research_incomplete` coverage-repair behaviour unchanged pending maintainer review.

## Next step and blockers

Review local commits, push `fix/story-citation-normalisation`, and open a PR for issue #198. No blockers.
