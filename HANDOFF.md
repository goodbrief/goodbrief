# Handoff

Branch feat/recap-modules-core is at 224eee2. The pass 3 fixes are uncommitted. Remote CI has only tested the earlier commit.

The install contract defaults RECAP_MODULES to on for the API and recap job. Setting it to off restores generation from legacy preferences. The adapter reference was regenerated from the interfaces.

Legacy import enables daily weather and markets modules only for selections that matched saved locations or watchlist symbols. An absent or empty watchlist yields a disabled markets module prefilled from saved market_tickers, seed tickers or adapter defaults, in that order. Existing imports preserve later edits.

Disposable PostgreSQL 17.12 passed all 24 focused recap tests. The full API suite passed 2,596 tests and skipped one. The reader passed 427 and skipped five. All 17 install-config tests passed. Lint finished with zero errors and 44 warnings. Both typechecks and both builds passed. The docs reference, build and link checks passed across 187 HTML files.

Apply the additive schema before upgrading the API and worker. The reversible procedure is in docs/recap-modules-migration.md. Remote CI for these edits is pending. Reader widget placement and authenticated attachment image delivery remain open.
