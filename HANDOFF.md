# Handoff

Branch `content/landing-rework` (from `main` 0d8f8ac) reworks the landing page
`public/open-source/index.html` and adds its only script,
`public/open-source/landing.js`, loaded from `/open-source/landing.js`.

The page leads with a value headline and a ten-step clickable sample of the
reader (library, cited morning edition, recurring brief, followed story,
article chat, change tracker, episode brief, full-history search, MCP grants,
agent report). All sample data is fictional. It has no external requests, no
inline script and no data: images. Open source is a supporting line.

Any host serving the page must allow same-origin scripts (`script-src 'self'`)
and serve the script path. Without them the page still renders the static
first step and every section; only the demo stays inactive.

Verified: the working-tree privacy scan passed; headless Chrome at 1440 and
390 px clicked all ten steps, keyboard navigation, the ten feature jumps and a
citation round trip with no console errors and no horizontal overflow, under
both a same-origin-script CSP and a no-script CSP. Lint, typecheck, tests and
build were not rerun for this static change; PR CI covers them.

Open: merge only after review and green CI. Publishing is a separate operator
step. Self-hosting with Docker Compose is still planned, not built.
