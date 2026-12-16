# Handoff

Branch `feat/recap-audio-formats-184` is based on `22446e5`. Commit `01a4a67` expands the public global pronunciation seed and upgrade migration for #184 on PR #185.

Custom discussion settings and pronunciation entries live in PostgreSQL. Unconfigured editions default to read-aloud only; discussion stays disabled until an owner configures a prompt and two to six hosts with voices in Settings or MCP. No edition name or schedule enables discussion automatically.

Table `recap_pronunciations` seeds generic global currency, unit (including `bps`) and common abbreviation readings (`user_id IS NULL`) identically in `tools/db/seeds/recap-pronunciations.sql` and `tools/db/migrations/recap-audio-formats.up.sql`, overlaid with owner rows and suppressions (`currency`, `unit`, `term`, `handle`). The speech normalizer and transcript checks use only database rows with no code fallback, and account erasure preserves global defaults.

See `tools/db/migrations/recap-audio-formats.md` for the reversible migration. No production migration was applied.

Local typechecks, lint, unit tests, builds, startup smoke, recap contracts, docs build, link checks and privacy/secret scans passed. Cloud PostgreSQL 15 integration suites verified the global seed normalization path, migration upgrade/rollback/re-upgrade, owner overrides, account erasure, enclosures and MCP dictionary tools.

Remaining work: review, merge and operator deployment with owner-specific configuration outside this repo. Live voice quality, latency and cost remain unverified. No blockers.
