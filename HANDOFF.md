# Handoff

Branch `fix/future-feed-dates` starts at `1c07989`. Commit `3489026` caps future feed dates and corrects publication times during RSS sync.

The shared date parser uses the current time for a parsed date in the future. Past dates retain their parsed timestamps. Missing and invalid dates still use the current time, so an item that repeatedly supplies one of those values can receive a new timestamp on each sync.

The existing batch upsert corrects a saved article when its incoming publication time differs. A date correction alone preserves the body, excerpt, image and content source. Ordinary hydration and forced gallery refresh retain their existing update rules. A saved article can receive a correction the next time its URL appears in the feed. The change requires no migration or backfill.

The regression tests failed against the base and passed with the fix. A disposable PostgreSQL check exercised a future-dated insert, a publisher correction, a repeat sync with zero writes, a hydration retry and a forced gallery refresh. The API and root test suites completed with skips. Both typechecks and builds, the API startup check and the Markdown link check passed. Root lint completed with warnings.

This is a local checkpoint. Opening a PR, reviewing its CI results, merging and releasing await maintainer approval.
