# Handoff

Branch feat/recap-modules-mcp is stacked on core checkpoint 224eee2. The MCP and documentation changes are uncommitted. Hosted CI is pending.

The MCP registry exposes 19 recap operations under the SPEC names and their recap_ aliases. Reads use settings:read. Writes use settings and record the authenticated client in revision history. Preview and validation use the core service. The existing aggregate settings tools retain their grants.

The customization guide, examples, generated schemas and Settings IA mapping cover editions, widgets, previews, history and operator Custom code. The generated adapter reference now includes the stacked core registry contract.

On disposable PostgreSQL 17.12, all 218 API suites passed, with 2,610 tests passed and one skipped. The 257 focused tests include 23 new tests. The reader passed 427 tests with five skips on the full two-worker rerun. One reader assertion failed on the first unrestricted run and passed in isolation. Both typechecks and application builds passed.

The documentation built 190 pages. All 40,527 internal links and asset references passed. Playwright verified the guide and reference flow at desktop and mobile widths. Source lint passed with 44 warnings.

Shared weather and watchlist settings and aliases for pre-existing tools belong to the separate settings-parity branch. Reconcile generated references after combining the branches. The core registry exposes source location and version but has no code change timestamp.
