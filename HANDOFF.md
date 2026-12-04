# Handoff

Branch content/unserve-marketing-landing is based on main e180225 and
implements issue #21. The marketing landing HTML and script moved from
the application public directory to site/index.html and
site/open-source/landing.js. Both files match the previous public copies
byte for byte. site/README.md records the operator upload mapping,
including the shared favicon still stored under public/.

The Auth footer now points at the marketing homepage instead of the
removed application path. The application robots file disallows all
crawling. No special redirect was added; unknown paths still use the
existing SPA fallback. A repository search no longer finds an
application reference to the old path.

Lint passed with 0 errors and 44 warnings. Typecheck passed. Frontend
tests: 377 passed, 5 skipped (77 files passed, 2 skipped). The
production frontend build completed and its output directory contained
neither open-source/index.html nor open-source/landing.js. A full
worktree privacy scan and a whitespace check passed.

Open: merge only after review and green CI. This change is not a
release. Self-hosting with Docker Compose is still planned, not built.
