# Marketing landing page

`site/` is the only source of the `goodbrief.co` marketing page. It is excluded
from the application build and has no build step.

## Deployed tree

The operator's release deploys `site/` from the pinned public commit, without
this README, plus `public/favicon.ico`:

| File | Purpose |
| --- | --- |
| `home.html` | The page, served at `/` |
| `open-source/landing.js` | The interactive demo and the enterprise form, the only script |
| `og.png` | Share image (1200 × 630) |
| `_headers` | Security headers, including the Content Security Policy, and Cache-Control so the page and landing script revalidate on each visit |
| `_redirects` | A 200 rule per served file, legacy paths and docs redirects |
| `robots.txt`, `sitemap.xml`, `llms.txt` | Crawler and index files |

## Rules

- The homepage script tag includes `?v=` plus the first 12 hex characters of the SHA-256 of `open-source/landing.js`, so a changed script is a new URL. After editing the script, run `node scripts/sync-landing-script-query.mjs`. `scripts/site.test.mjs` checks the hash and the Cache-Control headers (`public, max-age=0, must-revalidate` on `/`, `/home.html` and the script).
- Keep static, dependency-free files with no analytics or third-party origins.
  The only network call is the enterprise form's POST to the API
  (`data-endpoint`), which the CSP `connect-src` allows and nothing else. The
  recipient address and mail key are API settings and never appear here; see
  [docs/enterprise-interest.md](../docs/enterprise-interest.md). A new served file needs a 200 rule in `_redirects` and an entry
  in `scripts/site.test.mjs`. Run `node --test scripts/site.test.mjs`.
- Update this page in the same PR as any user-visible feature change (see
  [AGENTS.md](../AGENTS.md)). Demo labels must match the app's current labels,
  and links must point to existing docs pages.
- A change reaches `goodbrief.co` only through a release that pins a public
  commit containing it.
