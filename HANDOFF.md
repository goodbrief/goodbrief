# Handoff

Branch feat/recap-modules-core is at f4e006d. PR #117 has a local, uncommitted merge of main at 709da03. The sandbox made the normal worktree index read-only. A separate local Git index holds the resolved merge against the branch's working files. Remote CI for this tree is pending.

The install schema retains RECAP_MODULES for the API and recap job. It defaults to on and renders explicit bindings only. Setting it to off selects legacy generation and preserves saved editions. The merge keeps main's single adapter-engine path and idempotent newsletter redelivery. The generated adapter and MCP references match their sources.

On disposable PostgreSQL 17.12, all 24 focused recap tests passed. The full API suite passed 2,591 tests and skipped one. The reader passed 427 and skipped five on a full rerun after a listing-dialog timeout. All 16 install-config tests passed. Lint reported zero errors and 44 warnings. Both typechecks and both builds passed. Docs checks covered 84 tools and 39,208 internal links and asset references across 187 HTML files.

Apply the additive schema in docs/recap-modules-migration.md before upgrading the API and worker. Reader widget placement and authenticated attachment image delivery remain open.
