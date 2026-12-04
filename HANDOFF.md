# Handoff

Branch `content/landing-rework` (from `main` 0d8f8ac) reworks the landing page
`public/open-source/index.html` and adds its only script,
`public/open-source/landing.js`, loaded from `/open-source/landing.js`.

The headline is "The signals that matter to you, from every source you follow."
A ten-step clickable sample of the reader covers the library, a cited morning
edition, a recurring brief, a followed story, article chat, a change tracker,
an episode brief, full-history search, MCP grants and an agent report. All
sample data is fictional. The page has no external requests, no inline script
and no data: images. Open source is a supporting line.

Any host serving the page must allow same-origin scripts (`script-src 'self'`)
and serve the script path. Without them the page still renders the static
first step and every section; only the demo stays inactive.

Verified: the working-tree privacy scan passed. Headless Chrome at 1440 and
390 px clicked all ten steps, keyboard navigation, the ten feature jumps and a
citation round trip with no console errors and no horizontal overflow. Lint,
typecheck, tests and build were not rerun for this static change; PR CI
covers them.

Open: merge only after review and green CI. Publishing is a separate operator
step. Self-hosting with Docker Compose is still planned, not built.
