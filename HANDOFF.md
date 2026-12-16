# Handoff

Branch `fix/recap-discussion-script-retry` starts at `8a5c616` and continues PR #187 through `46ae3b9`.

Discussion script requests now declare exact section and item counts, the turn minimum derived from host count and required sections, the forty-turn cap, the per-turn character limit and the rule to group multiple items per turn rather than drop coverage. Configurations whose coverage target requires more than forty sections fail before any model call. The schema constraints and single validation-only corrective retry remain in place.

Script and grounding calls omit fixed output token caps by using the provider output limit and run over the long recap transport with timeouts derived from `recapModelBudget` and one shared generation deadline that reserves ten minutes for speech. Both calls emit sanitized structured diagnostics with finish reason, visible length, script turn count and provider prompt, visible and thinking token counts without recap text or identifiers.

Reasoning-model discussions queue to the existing Cloud Run recap job under the profile recovery lease and a seventy-five-minute `recap_audio` lease, returning accepted in-progress status while the reader polls across the matching seventy-five-minute watch window. Read-aloud and standard-budget discussions remain in-request, and lease renewal keeps long runs fenced to the active owner. No database schema or deployment configuration changed.

API, frontend, docs-site and privacy checks passed locally; PostgreSQL integration suites run in CI. Verify green PR CI before landing.
