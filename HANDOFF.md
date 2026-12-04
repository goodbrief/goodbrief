# Handoff

Branch `content/hero-headline-wrap` (from `main` b52a3c9) adjusts the landing
page headline wrap in `public/open-source/index.html`. The comma sits inside
the italic phrase, "from every source" is kept together, and the headline
type is slightly smaller so it does not wrap onto five lines.

There is no script change. Hosting still needs same-origin scripts
(`script-src 'self'`) for the demo; without them the first step stays
static.

Verified with headless Chrome at 1440, 1280, 1024, 768 and 390 px.
Lint, typecheck, tests and build were not rerun for this static change;
PR CI covers them.

Open: merge only after review and green CI. Publishing is a separate
operator step. Self-hosting with Docker Compose is still planned, not built.
