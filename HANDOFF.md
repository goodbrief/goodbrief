# Handoff

Branch `feat/recap-audio-formats-184` is based on `22446e5`. Commit `b1fb8ec` completes the review updates for #184 on PR #185.

Custom discussion settings and pronunciation entries now live in PostgreSQL. Unconfigured editions default to read-aloud only; discussion stays disabled and unconfigured until an owner configures a prompt and two to six hosts with voices in Settings or MCP. No edition name or schedule enables discussion automatically.

Table `recap_pronunciations` stores generic global ISO currency and SI unit defaults overlaid with owner rows and suppressions, categorized as `currency`, `unit`, `term` or `handle`. The speech normalizer and transcript checks use only database rows with no code fallback. Settings and MCP share validation, versioning and rollback, and account erasure clears owner rows while preserving global defaults.

See `tools/db/migrations/recap-audio-formats.md` for the reversible migration. No production migration was applied.

Local typechecks, lint, unit tests, builds, startup smoke, recap contracts, docs build and link checks, markdown links and privacy/secret scans passed. PostgreSQL integration tests, pinned toolchain and CSS checks run in cloud CI because this container lacks a local PostgreSQL server.

Cloud CI on the new head, review and deployment remain pending. Live provider voice quality, latency and cost remain unverified. No merge or release is included.
