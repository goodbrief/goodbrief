# Handoff

Branch: `fix/story-citation-normalisation` (base `origin/main` at `a7701b9`), for issue #198. Pushed for review; not merged.

## What changed

- Story citation normalisation in `api/src/lib/storyEvidence.ts` runs before validation. `evidence:ID` citations, raw URLs matching selected evidence after normalisation, selected library reader links, grounding redirects, unambiguous publisher URLs for unresolved grounding redirects, link titles, angle destinations, reference definitions and autolinks map to the stored canonical evidence URL. Unmatched links, unknown IDs, unsafe schemes, bare `www.` mentions and leftover `evidence:` text become plain text.
- `validateResearchResult` still rejects raw HTML and unverified links, and fails a completed report left with no valid citation.
- Bounded, sanitized operator diagnostics are stored in `story_runs.result` on validation failure. They are excluded from the runs API, the idempotent run response, `safeDiagnostics` and MCP `story_run` reads.
- Provider HTTP 429 errors are recorded as `quota`, not `credentials`, and stay retryable, without SQL changes.
- Updated the story-citations decision page and the changelog.

## Verified state

API and root typechecks, unit tests, lint, builds, Markdown link check and privacy scan pass locally. PostgreSQL integration tests run in CI.

## Decisions and open issues

`research_incomplete` behaviour is unchanged; findings are reported separately for review.

## Next step and blockers

Review the pull request and wait for CI. Merging needs the maintainer's approval.
