# Handoff

Branch: `fix/recap-gemini-econnreset-resilience` (base `origin/main` at `0c1599e`, latest fix commit `0acd76f`).

## What changed

- Long-running Gemini calls now stream via `readGeminiSSEStream` so long-running requests do not hit idle socket timeouts, and `readSSEPayloads` cancels uncompleted stream readers on early exit or error.
- Mid-stream Gemini SSE 429 and 503 errors now map to `LLMRateLimitError` and `LLMTransientError` so they participate in retry and fallback policies.
- Recap recovery retries allowlisted transient network drops with no HTTP response (such as `ECONNRESET` and `EPIPE`) up to the bounded per-slot attempt cap while keeping `TimeoutError`, `AbortError`, deadlines, HTTP 500/502/504, and crashed pending steps non-retryable.
- Updated `docs-site/src/content/docs/decisions/uncertain-spend.md` to document the bounded transient network-drop retry exception.

## Verified state

Targeted unit tests for LLM story/stream policy and recap recovery pass after the code changes; full test, typecheck, build, markdown-link, and privacy-scan verification runs after this handoff commit.

## Decisions and open issues

No open code issues. Keep `TimeoutError` excluded even when wrapped with a transport error cause so caller timeouts never trigger automatic recap retries.

## Next step and blockers

Inspect the branch, push `fix/recap-gemini-econnreset-resilience`, and open a pull request to `main`. No blockers.
