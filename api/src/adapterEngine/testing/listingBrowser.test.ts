// Run with LISTING_BROWSER=1, a disposable MCP_TEST_DATABASE_URL and local Playwright.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, describe, it, vi } from "vitest";
import type { Pool } from "pg";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { listingApp, seedListing } from "./__tests__/listingReaderFixture.js";

let pool: Pool;
vi.mock("../../lib/db.js", () => ({ getPool: () => pool }));
describe.skipIf(process.env.LISTING_BROWSER !== "1")("paged listing browser", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, p => { pool = p; });
  it("pages, searches and expands live filtered statistics at both reader widths", async () => {
    vi.stubEnv("ADAPTER_ENGINE", "on");
    const { owner, feed } = await seedListing(pool, 120);
    const foreign = await seedListing(pool, 1);
    const api = listingApp(owner), root = fileURLToPath(new URL("../../../../", import.meta.url));
    const require = createRequire(import.meta.url);
    const { chromium } = require("playwright-core");
    const { build } = await import("vite");
    // Vitest runs in api/. Generate utilities for the actual frontend sources.
    const styles = require("tailwindcss/loadConfig")(root + "tailwind.config.ts");
    const bundle = await build({
      root, configFile: false, envFile: false, publicDir: false, logLevel: "error", resolve: { alias: { "@": root + "src" } },
      css: { postcss: { plugins: [require("tailwindcss")({ ...styles, content: [root + "src/**/*.{ts,tsx}"] }), require("autoprefixer")()] } },
      plugins: [{
        name: "reader-fixture", enforce: "pre", resolveId(id) {
          if (id.endsWith("/lib/firebase-auth")) return root + "scripts/verify/listing-auth.mjs";
        }, transform(code, id) {
          if (id.endsWith("/src/index.css")) return code.replace(/^@import url[^\n]+\n/, "");
        }
      }],
      build: { write: false, cssMinify: false, cssCodeSplit: false, rolldownOptions: { input: root + "src/main.tsx" } },
    });
    const output = (Array.isArray(bundle) ? bundle[0] : bundle) as { output: { type: string; fileName: string; isEntry?: boolean; code?: string; source?: string }[] };
    const script = output.output.find(x => x.isEntry).fileName;
    const css = output.output.find(x => x.fileName.endsWith(".css")).fileName;
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
    try {
      for (const width of [1280, 390]) {
        const context = await browser.newContext({ viewport: { width, height: 840 }, serviceWorkers: "block" });
        const page = await context.newPage(), requests: string[] = [];
        const link = "http://localhost/?" + new URLSearchParams({
          feed, listings: "1", listingState: JSON.stringify({ page: 2 }),
        });
        const errors: string[] = [];
        page.on("pageerror", err => errors.push(err.message));
        await page.route("**/*", async route => {
          const url = new URL(route.request().url());
          if (url.origin !== "http://localhost") return route.abort();
          if (url.pathname.startsWith("/api/adapter-records/")) {
            requests.push(url.pathname);
            if (!route.request().headers().authorization) return route.fulfill({ status: 401 });
            const res = await api.request(url.pathname.replace("/api/adapter-records", "/records") + url.search);
            return route.fulfill({ status: res.status, contentType: "application/json", body: await res.text() });
          }
          if (url.pathname.startsWith("/api/")) {
            const data = {
              "/api/feeds": [{ id: feed, title: "Workshop feed", feed_type: "newsletter" }],
              "/api/auth/approval-status": { approved: true },
              "/api/auth/security/session": { verification_required: false },
              "/api/auth/profile": { preferences: {} },
            };
            return route.fulfill({ json: data[url.pathname] ?? [] });
          }
          if (url.pathname === "/") return route.fulfill({
            contentType: "text/html", body: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
            <link rel="stylesheet" href="/${css}"><main id="root"></main><script type="module" src="/${script}"></script>`
          });
          const asset = output.output.find(x => "/" + x.fileName === url.pathname);
          if (!asset) return route.abort();
          return route.fulfill({ contentType: asset.type === "chunk" ? "application/javascript" : "text/css", body: asset.code ?? asset.source });
        });
        await page.goto(link);
        await page.getByRole("button", { name: "Sign In", exact: true }).waitFor();
        expect(requests).toHaveLength(0);
        await page.getByPlaceholder("Email", { exact: true }).fill("reader@example.com");
        await page.getByPlaceholder("Password", { exact: true }).fill("fixture-password");
        await page.getByRole("button", { name: "Sign In", exact: true }).click();
        await page.getByText("120 listings", { exact: true }).waitFor();
        await page.getByText("2 / 3", { exact: true }).waitFor();
        expect(page.url()).toBe(link);
        expect(requests).toEqual(["/api/adapter-records/listings/feed/" + feed]);
        await page.getByLabel("Sort by").selectOption("quantity/asc");
        await page.getByLabel("Minimum", { exact: true }).fill("2");
        await page.getByText("118 listings", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Next" }).click();
        await page.getByText("2 / 3", { exact: true }).waitFor();
        const shared = page.url();
        expect(JSON.parse(new URL(shared).searchParams.get("listingState"))).toMatchObject({
          page: 2, filters: { quantity: { min: 2 } }, sort: { field: "quantity", direction: "asc" },
        });
        await page.reload();
        await page.getByText("2 / 3", { exact: true }).waitFor();
        expect(await page.getByLabel("Sort by").inputValue()).toBe("quantity/asc");
        expect(await page.getByLabel("Minimum", { exact: true }).inputValue()).toBe("2");
        await page.getByRole("button", { name: "Show statistics" }).click();
        await page.getByRole("heading", { name: "Yearly prices" }).waitFor();
        await page.getByRole("searchbox").fill("catalog-120");
        await page.getByText("1 listing", { exact: true }).waitFor();
        await page.getByRole("heading", { name: "Item 120", exact: true }).waitFor();
        await page.getByRole("heading", { name: "Yearly prices" }).waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await page.getByRole("button", { name: "Close", exact: true }).click();
        const entry = page.getByRole("link", { name: "Listings", exact: true });
        await entry.waitFor();
        expect(new URL(page.url()).search).toBe("?feed=" + feed);
        await entry.click();
        await page.getByText("120 listings", { exact: true }).waitFor();
        await page.goBack();
        await entry.waitFor();
        await page.goForward();
        await page.getByText("120 listings", { exact: true }).waitFor();
        await page.goto(link.replace(feed, foreign.feed));
        await page.getByText("Listing unavailable.", { exact: true }).waitFor();
        expect(await page.getByRole("list", { name: "Listings" }).count()).toBe(0);
        expect(errors).toEqual([]);
        await context.close();
      }
    } finally { await browser.close(); vi.unstubAllEnvs(); }
  }, 90000);
});
