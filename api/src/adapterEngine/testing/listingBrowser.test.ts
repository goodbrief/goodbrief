// Run with LISTING_BROWSER=1, a disposable MCP_TEST_DATABASE_URL and local Playwright.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, describe, it, vi } from "vitest";
import type { Pool } from "pg";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { listingApp, seedListing } from "./__tests__/listingReaderFixture.js";
import { seedHousingBrowser } from "./__tests__/housingBrowserFixture.js";

let pool: Pool;
vi.mock("../../lib/db.js", () => ({ getPool: () => pool }));
describe.skipIf(process.env.LISTING_BROWSER !== "1")("paged listing browser", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, p => { pool = p; });
  it("opens the dashboard, drills into listings and restores the reader URL at both reader widths", async () => {
    vi.stubEnv("ADAPTER_ENGINE", "on");
    const { owner, feed } = await seedHousingBrowser(pool);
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
    // Stored URLs pass the public HTTPS policy. Redirect their synthetic image
    // host to a second loopback origin serving ordinary images without CORS.
    const imageServer = createServer((req, res) => {
      const roof = ["#956650", "#627883", "#647660"][Number(req.url.slice(1)) % 3];
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="160" viewBox="0 0 480 160">
        <rect width="480" height="160" fill="#dfebee"/><path d="M0 112Q110 62 236 106T480 86V160H0" fill="#9cad95"/>
        <path d="M140 148V80l72-40 105 35v73" fill="#eadbc7"/><path d="m128 82 83-49 122 39-14 9-107-34-70 42" fill="${roof}"/>
        <path d="M167 93h23v26h-23zm81-6h32v26h-32z" fill="#719397"/><path d="M207 100h22v48h-22z" fill="#776758"/>
      </svg>`);
    });
    await new Promise<void>(resolve => imageServer.listen(0, "127.0.0.1", resolve));
    const worker = readFileSync(join(root, "public/sw.js"));
    const readerServer = createServer((req, res) => {
      if (req.url === "/sw.js") {
        res.writeHead(200, { "Content-Type": "text/javascript" });
        return res.end(worker);
      }
      const asset = output.output.find(part => "/" + part.fileName === req.url);
      if (asset) {
        res.writeHead(200, { "Content-Type": asset.type === "chunk" ? "application/javascript" : "text/css" });
        return res.end(asset.code ?? asset.source);
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(req.url === "/image-test" ? "<title>Image check</title>" :
        `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
        <link rel="icon" href="data:,"><link rel="stylesheet" href="/${css}"><div id="root"></div><script type="module" src="/${script}"></script>`);
    });
    await new Promise<void>(resolve => readerServer.listen(0, "127.0.0.1", resolve));
    const readerOrigin = "http://localhost:" + (readerServer.address() as AddressInfo).port;
    const imageOrigin = "http://127.0.0.1:" + (imageServer.address() as AddressInfo).port;
    try {
      const probe = await browser.newPage();
      await probe.goto(readerOrigin + "/image-test");
      const widths = await probe.evaluate(async src => {
        const widths = [];
        for (const cors of [true, false]) {
          const image = new Image();
          if (cors) image.crossOrigin = "anonymous";
          image.src = src;
          await image.decode().catch(() => {});
          widths.push(image.naturalWidth);
        }
        return widths;
      }, imageOrigin + "/0");
      expect(widths).toEqual([0, 480]);
      await probe.close();
      for (const width of [1280, 390]) {
        const context = await browser.newContext({ viewport: { width, height: 840 }, serviceWorkers: "allow", reducedMotion: "reduce" });
        const page = await context.newPage(), requests: string[] = [];
        page.setDefaultTimeout(6000);
        const link = readerOrigin + "/?" + new URLSearchParams({ feed, listings: "1" });
        const errors: string[] = [];
        page.on("pageerror", err => errors.push(err.message));
        const consoleErrors: string[] = [];
        page.on("console", msg => { if (msg.type() === "error") consoleErrors.push(msg.text()); });
        const shot = async (name: string) => {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.mouse.move(0, 0);
          const locality = await page.getByRole("group", { name: "Locality" }).evaluate((row: HTMLElement) => {
            const { flexWrap, overflowX } = getComputedStyle(row);
            const rows = new Set(Array.from(row.children, chip => chip.getBoundingClientRect().top)).size;
            row.scrollLeft = row.scrollWidth;
            const scrolls = row.scrollLeft > 0;
            row.scrollLeft = 0;
            return { flexWrap, overflowX, rows, scrolls };
          });
          expect(locality).toEqual({ flexWrap: "nowrap", overflowX: "auto", rows: 1, scrolls: true });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          expect(await page.locator('[role="dialog"],[aria-modal="true"]').count()).toBe(0);
          if (process.env.LISTING_SCREENSHOT_DIR) await page.screenshot({
            path: join(process.env.LISTING_SCREENSHOT_DIR, `parity-${name}-${width}.png`), fullPage: true, animations: "disabled",
          });

        };
        await page.route("**/*", async route => {
          const url = new URL(route.request().url());
          if (url.origin === "https://example.com" && /^\/listing\/image\/\d+$/.test(url.pathname)) {
            return route.fulfill({ status: 302, headers: { location: imageOrigin + "/" + url.pathname.split("/").pop() } });
          }
          if (url.origin === imageOrigin) return route.continue();
          if (url.origin !== readerOrigin) return route.abort();
          if (url.pathname.startsWith("/api/adapter-records/")) {
            requests.push(url.pathname);
            if (!route.request().headers().authorization) return route.fulfill({ status: 401 });
            const res = await api.request(url.pathname.replace("/api/adapter-records", "/records") + url.search);
            return route.fulfill({ status: res.status, contentType: "application/json", body: await res.text() }).catch(() => {});
          }
          if (url.pathname.startsWith("/api/")) {
            const data = {
              "/api/articles": [{ id: "fixture-email", feed_id: feed, feed_title: "Example property listings",
                feed_type: "newsletter", title: "Weekly property email", excerpt: "New listings from the weekly edition.",
                published_at: "2026-01-05T09:00:00Z", tag_ids: [], is_read: true }],
              "/api/feeds": [{ id: feed, title: "Example property listings", feed_type: "newsletter" }],
              "/api/auth/approval-status": { approved: true },
              "/api/auth/security/session": { verification_required: false },
              "/api/auth/profile": { preferences: { theme: "swiss", colorMode: "light" } },
            };
            return route.fulfill({ json: data[url.pathname] ?? [] });
          }
          return route.continue();
        });
        await page.goto(readerOrigin + "/?feed=" + feed);
        await page.getByRole("button", { name: "Sign In", exact: true }).waitFor();
        await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL === location.origin + "/sw.js");
        expect(requests).toHaveLength(0);
        await page.getByPlaceholder("Email", { exact: true }).fill("reader@example.com");
        await page.getByPlaceholder("Password", { exact: true }).fill("fixture-password");
        await page.getByRole("button", { name: "Sign In", exact: true }).click();
        const dashboard = page.getByRole("tab", { name: "Dashboard" }), listings = page.getByRole("tab", { name: "Listings" });
        const pane = page.getByRole("main"), yearly = pane.getByRole("table", { name: "Year-over-year trends" });
        await yearly.getByRole("rowheader", { name: "2022" }).waitFor();
        await page.goto(link);
        await yearly.getByRole("rowheader", { name: "2022" }).waitFor();
        const heading = pane.getByRole("heading", { level: 2, name: "Example property listings" });
        expect(await heading.evaluate(el => {
          const { outlineStyle, outlineColor, boxShadow } = getComputedStyle(el);
          return {
            focused: el === document.activeElement,
            outlineVisible: outlineStyle !== "none" && outlineColor !== "rgba(0, 0, 0, 0)",
            boxShadow,
          };
        })).toEqual({ focused: true, outlineVisible: false, boxShadow: "none" });
        expect(await listings.innerText()).toContain("8,190");
        const chip = pane.getByRole("button", { name: "8700 Küsnacht" }), period = pane.getByRole("button", { name: "3M", exact: true });
        const region = (name: string) => pane.getByRole("region", { name, exact: true });
        const monthly = region("Price/m² over time"), histogram = region("Price distribution");
        expect(await monthly.locator(".recharts-area-dot").count()).toBeGreaterThan(40);
        expect(await histogram.locator(".recharts-bar-rectangle").count()).toBeGreaterThan(10);
        expect(await yearly.evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1)).toBe(true);
        await shot("dashboard");
        await period.click();
        await page.waitForFunction(() => !document.querySelector("table"));
        expect(await dashboard.getAttribute("aria-selected")).toBe("true");
        await pane.getByRole("button", { name: "All time" }).click();
        await yearly.waitFor();
        const supply = region("Median price").getByRole("button");
        const all = await supply.innerText();
        await chip.click();
        await page.waitForFunction(old => !document.body.innerText.includes(old), all);
        await yearly.waitFor();
        expect(await supply.innerText()).not.toBe(all);
        await supply.click();
        expect(await chip.getAttribute("aria-pressed")).toBe("true");
        await chip.click();
        const cards = pane.getByRole("list", { name: "Listings" }).getByRole("listitem");
        await pane.getByText("8,190 listings", { exact: true }).waitFor();
        expect(await cards.count()).toBe(50);
        for (const image of await cards.locator("img").all()) {
          await image.scrollIntoViewIfNeeded();
          await image.evaluate(async (el: HTMLImageElement) => { await el.decode(); });
        }
        expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(readerOrigin + "/sw.js");
        await shot("listings-grid");
        await pane.getByRole("button", { name: "Next" }).click();
        await pane.getByText(/^2 \/ /).waitFor();
        await page.reload();
        await pane.getByText(/^2 \/ /).waitFor();
        await pane.getByRole("button", { name: "Filters" }).click();
        await page.getByRole("group", { name: "Area", exact: true }).getByLabel("Minimum").fill("120");
        await page.keyboard.press("Escape");
        await pane.getByRole("searchbox").fill("Example Lane 5300");
        await dashboard.click();
        await region("Median price").waitFor();
        expect(await yearly.count()).toBe(0);
        await pane.getByRole("tab", { name: "Emails (1)" }).click();
        await pane.getByText("Weekly property email", { exact: true }).waitFor();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.goBack();
        await region("Median price").waitFor();
        expect(consoleErrors).toEqual([]);
        await page.goto(link.replace(feed, foreign.feed));
        await page.getByText("Listing unavailable.", { exact: true }).waitFor();
        expect(await page.getByRole("list", { name: "Listings" }).count()).toBe(0);
        expect(errors).toEqual([]);
        await context.close();
      }
    } finally { readerServer.close(); imageServer.close(); await browser.close(); vi.unstubAllEnvs(); }
  }, 90000);
});
