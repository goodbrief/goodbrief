# Marketing landing page

`site/` holds the marketing landing page copy for the `goodbrief.co` apex. It is
excluded from the application build.

## Served files

The operator uploads these files from a reviewed public commit. Headers,
redirects, `robots.txt`, sitemap and `llms.txt` are maintained with the
operator's deployment.

| Repository file | Upload destination | Notes |
| --- | --- | --- |
| `site/index.html` | `home.html` | Served at `/` |
| `site/open-source/landing.js` | `open-source/landing.js` | Interactive demo script |
| `site/og.png` | `og.png` | Share image |
| `public/favicon.ico` | `favicon.ico` | Site icon |

## Rules

- Keep `site/` dependency-free static files with no analytics or third-party
  origins.
- Update this copy in the same PR as any user-visible feature change (see
  [AGENTS.md](../AGENTS.md)).
- Labels in the demo must match the app's current labels.
- Links must point to existing docs pages.
