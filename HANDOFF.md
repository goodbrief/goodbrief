# Handoff

Branch docs/ruleset-merge-method starts at 501699b2 (main after site/ became
the complete and only source of the marketing page).

docs/github-settings.md now records the default-branch ruleset as applied:
rebase is the only allowed merge method, which is how GitHub evaluates an
approved fast-forward of the exact PR head, and admins can bypass only
through a pull request. Web merge buttons stay unused.

Main state: AGENTS.md holds the docs ownership map and upkeep rules, the
Markdown link check and scripts/site.test.mjs run in Application checks, and
site/ is deployed by the operator's release from the pinned public commit.

Verification for this branch is in its pull request. Next: review, CI and
fast-forward landing.
