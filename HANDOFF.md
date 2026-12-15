# Handoff

Branch `feat/recap-audio-formats-184` is based on `22446e5`. Implementation commit `eba7a66` addresses #184.

Read-aloud and three-host discussion now share one on-demand pipeline. Edition revisions store formats and pronunciation overrides. Owner-wide dictionary edits have independent versions and rollback. Settings and MCP use the same validation. Weekly startup discussions default to early-stage sections first and an 85% coverage target.

The generation request requires a format kind. Scripts must pass speaker, order, coverage, numeric and grounding checks. Both formats normalize speech and verify each turn against a transcript. A failed or inconclusive turn stops publication. Per-format leases and saved status prevent duplicate work.

The upgrade preserves existing read-aloud IDs and enclosure proofs. A disposable PostgreSQL test exercised upgrade, rollback and re-upgrade with feed and signed redirect checks. See `tools/db/migrations/recap-audio-formats.md` for the coordinated schema and client change.

Local typechecks, lint, tests, builds, startup smoke, recap contracts, documentation and dependency checks passed. Desktop and mobile browser checks used offline providers. The staged tree passed privacy and secret scans.

PR review and head CI remain pending at this checkpoint. The CSS comparison runs in cloud CI. English speech checks can refuse valid text. Voice quality, cost and timing with real providers remain unverified. No merge or release is included.
