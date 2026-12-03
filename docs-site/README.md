# GoodBrief documentation

The static Astro/Starlight site builds from the Markdown in `src/content/docs/`. Starlight supplies search, canonical and social metadata, and the sitemap. `astro.config.mjs` sets the site origin. Override it at build time with `DOCS_SITE_URL`.

## Local checks

From the repository root, with the reviewed Node and npm toolchain and Python 3 available:

```sh
node scripts/check-toolchain.mjs
node scripts/dependency-policy.mjs api
node scripts/dependency-policy.mjs docs-site
npm --prefix api ci --ignore-scripts
node api/scripts/patch-storage-transport.mjs --apply
npm --prefix docs-site ci --ignore-scripts
npm --prefix docs-site run check:mcp-reference
npm --prefix docs-site run build
npm --prefix docs-site run check:links
```

The MCP generator substitutes the public export’s empty adapter array in its own Node process before importing API discovery. It queries the actual tool list under different grants and records each advertised schema and fingerprint. Run `npm --prefix docs-site run generate:mcp-reference` after an intentional discovery change and review the Markdown difference.

The adapter tutorial and reference include source regions from the tested example and the two interface files. Run `npm --prefix docs-site run generate:adapter-snippets` after changing those files. The build checks each region against its source. Both references are ordinary Markdown, so their full code appears in the text index as well as the HTML. No database or application credentials are needed to build the site.

## Writing a page

Give each page a descriptive `title` and `description`. For a canonical question, use the question as the title and add a two- or three-sentence `answer` in frontmatter. The shared page-title component prints the answer directly under the H1. Put worked details, relevant implementation paths and related links in the body. The build generates `robots.txt`, `llms.txt` and `llms-full.txt` against the same origin as the sitemap and canonical links.

The downloadable release-notes RSS file is a fictional CC0 example. Its article links are placeholders. [CC0 dedication](https://creativecommons.org/publicdomain/zero/1.0/)

## Future Cloudflare Pages configuration

Use the public export as the source of a separate Pages project when publication is authorized. The build serves static files and needs no application secrets.

| Setting | Value |
| --- | --- |
| Root directory | `docs-site` |
| Framework preset | None (explicit static build) |
| Build command | `node ../scripts/check-toolchain.mjs && (cd .. && node scripts/dependency-policy.mjs docs-site) && npm ci --ignore-scripts && npm audit signatures --json && npm run build && npm run check:links` |
| Build output directory | `dist` relative to the root directory |
| Environment | `NODE_VERSION=24.22.3` with bundled npm 11.19.1, `SKIP_DEPENDENCY_INSTALL=1`, `ASTRO_TELEMETRY_DISABLED=1` |
| Canonical origin | Set `DOCS_SITE_URL` only to override the default in `astro.config.mjs`. |

The export must include the lock policy and toolchain scripts used above. The MCP drift check belongs in PR CI, where API development dependencies are available. [Pages build settings](https://developers.cloudflare.com/pages/configuration/build-configuration/)

After approval, associate the chosen documentation hostname in **Pages → Custom domains → Set up a custom domain**. Confirm the DNS record Pages proposes or create the required subdomain CNAME at the DNS provider. Wait for the hostname and certificate to activate. Check the homepage canonical, sitemap, robots and both text indexes against the chosen origin. [Pages custom-domain setup](https://developers.cloudflare.com/pages/configuration/custom-domains/)
