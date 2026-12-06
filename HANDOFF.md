# Handoff

Branch fix/recap-widget-placement is based on main at 87b787b and open as a PR for review. Main is unchanged.

Legacy import and new Settings widgets use after_body. Weather precedes Markets after prose and inline images, before email Sources. One-off recaps without a saved definition use legacy presentation and retain edition source filters. Plain-text email omits the Markets heading when there are no quotes.

The operator repair previews untouched version-one imported headers by default. Apply uses the normal owner-locked module update and records a reversible revision. Usage is in docs/recap-modules-migration.md. Previously published snapshots keep their saved placement.

Local toolchain, lint, typechecks, builds, API and reader tests passed. PostgreSQL covered import, delivery and repair. Playwright covered the Settings default and reader order at desktop and mobile widths. Remaining: owner review, fast-forward merge, private pin, API deploy, then the repair dry run and an approved apply on production.
