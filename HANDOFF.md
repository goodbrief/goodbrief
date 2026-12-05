# Handoff

Milestone 1 is verified in the feat/recap-modules-core worktree at base 6835587. Changes are uncommitted. Remote CI is pending.

The API stores owner-bound editions, ordered modules and revision history. Import supports a dry run and preserves subsequent edits. Preview and generation share prompt composition. Publication writes module versions in the lease-fenced digest insert. Account erasure deletes revisions, modules and editions in child-first order.

On disposable PostgreSQL 17.12, all 216 API suites passed (2,587 tests passed, one skipped). The 162 focused tests include account erasure under runtime grants and preservation of another owner's records. The reader suite passed 427 tests and skipped five. Lint returned zero errors and 44 warnings. Both typechecks, both builds, the custom-module contract check, synthetic prompt diff and schema up/down passed.

Apply the additive schema before upgrading. RECAP_MODULES=off on the API and worker restores legacy generation while preserving module settings. The downgrade procedure is in docs/recap-modules-migration.md.

The service is ready for MCP and Settings integration. The reader still needs ordered widget placement and authenticated attachment image delivery. Email currently groups widgets before or after the prose.
