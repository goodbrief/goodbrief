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
        const link = readerOrigin + "/?" + new URLSearchParams({
          feed, listings: "1",
        });
        const errors: string[] = [];
        page.on("pageerror", err => errors.push(err.message));
        const consoleErrors: string[] = [];
        page.on("console", msg => { if (msg.type() === "error") consoleErrors.push(msg.text()); });
        const shot = async (name: string) => {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.mouse.move(0, 0);
          const navToggle = page.getByRole("button", { name: "Open navigation" });
          if (width === 390) await navToggle.click();
          expect(await page.getByRole("button", { name: "All Articles", exact: true }).isVisible()).toBe(true);
          expect(await page.locator('[role="dialog"],[aria-modal="true"]').count()).toBe(0);
          if (process.env.LISTING_SCREENSHOT_DIR) await page.screenshot({
            path: join(process.env.LISTING_SCREENSHOT_DIR, `inline-${name}-${width}.png`), fullPage: true, animations: "disabled",
          });
          if (width === 390) await page.getByRole("button", { name: "Close navigation" }).click();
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
            return route.fulfill({ status: res.status, contentType: "application/json", body: await res.text() });
          }
          if (url.pathname.startsWith("/api/")) {
            const data = {
              "/api/articles": [{ id: "fixture-email", feed_id: feed, feed_title: "Example property listings",
                feed_type: "newsletter", title: "Weekly property email", excerpt: "New listings from the weekly edition.",
                published_at: "2026-01-05T09:00:00Z", tag_ids: [], is_read: true }],
              "/api/feeds": [{ id: feed, title: "Example property listings", feed_type: "newsletter" }],
              "/api/auth/approval-status": { approved: true },
              "/api/auth/security/session": { verification_required: false },
              "/api/auth/profile": { preferences: {} },
            };
            return route.fulfill({ json: data[url.pathname] ?? [] });
          }
          return route.continue();
        });
        await page.goto(link);
        await page.getByRole("button", { name: "Sign In", exact: true }).waitFor();
        await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL === location.origin + "/sw.js");
        expect(requests).toHaveLength(0);
        await page.getByPlaceholder("Email", { exact: true }).fill("reader@example.com");
        await page.getByPlaceholder("Password", { exact: true }).fill("fixture-password");
        await page.getByRole("button", { name: "Sign In", exact: true }).click();
        const dashboard = page.getByRole("tab", { name: "Dashboard" }), listings = page.getByRole("tab", { name: "Listings" });
        const yearly = page.getByRole("table", { name: "Yearly prices" });
        await yearly.getByRole("rowheader", { name: "2041" }).waitFor();
        expect(await dashboard.getAttribute("aria-selected")).toBe("true");
        expect(page.url()).toBe(link);
        expect(requests).toEqual(["/api/adapter-records/listings/feed/" + feed, "/api/adapter-records/listings/feed/" + feed + "/statistics"]);
        const pane = page.getByRole("main");
        expect(await pane.getByRole("heading", { name: "Example property listings" }).evaluate(el => el === document.activeElement)).toBe(true);
        expect(await page.locator('[role="dialog"]').count()).toBe(0);
        for (const label of ["Market overview", "Price by postcode", "Monthly CHF/m²", "Monthly direction", "Price distribution (CHF)", "Yearly prices"]) {
          const region = pane.getByRole("region", { name: label });
          await region.scrollIntoViewIfNeeded();
          expect(await region.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        }
        expect(await pane.getByRole("region", { name: "Monthly CHF/m²" }).locator(".recharts-line-dot").count()).toBeGreaterThan(1);
        expect(await pane.getByRole("region", { name: "Price distribution (CHF)" }).locator(".recharts-bar-rectangle").count()).toBeGreaterThan(1);
        expect(await pane.getByRole("region", { name: "Price by postcode" }).locator(".recharts-bar-rectangle").count()).toBe(3);
        await shot("dashboard");
        await pane.getByRole("button", { name: "0101" }).click();
        await page.getByText("20 listings", { exact: true }).waitFor();
        expect(await listings.getAttribute("aria-selected")).toBe("true");
        expect(JSON.parse(new URL(page.url()).searchParams.get("listingState")).filters).toEqual({ postcode: "0101" });
        await page.goBack();
        await yearly.waitFor();
        expect(await dashboard.getAttribute("aria-selected")).toBe("true");
        await listings.click();
        const cards = pane.getByRole("list", { name: "Listings" }).getByRole("listitem");
        await page.getByText("60 listings", { exact: true }).waitFor();
        await cards.first().getByText("CHF 2’300’000", { exact: true }).waitFor();
        await cards.first().getByText("156 m²", { exact: true }).waitFor();
        expect(await cards.count()).toBe(50);
        // Exercise the lazy loader, including the last card below the fold.
        for (const image of await cards.locator("img").all()) {
          await image.scrollIntoViewIfNeeded();
          await image.evaluate(async (el: HTMLImageElement) => { await el.decode(); });
        }
        expect(await cards.locator("img").evaluateAll(imgs => imgs.filter((img: HTMLImageElement) => img.naturalWidth > 0).length)).toBe(50);
        expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(readerOrigin + "/sw.js");
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        await shot("listings-grid");
        await page.getByRole("button", { name: "Next" }).click();
        await page.getByText("2 / 2", { exact: true }).waitFor();
        expect(await cards.count()).toBe(10);
        await cards.last().getByText("CHF 825’000 asking", { exact: true }).waitFor();
        await page.reload();
        await page.getByText("2 / 2", { exact: true }).waitFor();
        expect(await listings.getAttribute("aria-selected")).toBe("true");
        await page.getByLabel("Sort by").selectOption("area/asc");
        await page.getByRole("group", { name: "Area", exact: true }).getByLabel("Minimum").fill("100");
        await page.getByText("57 listings", { exact: true }).waitFor();
        await page.getByRole("searchbox").fill("Garden flat 60");
        await page.getByText("1 listing", { exact: true }).waitFor();
        await dashboard.click();
        await page.getByRole("region", { name: "Market overview" }).getByText("1", { exact: true }).waitFor();
        await page.reload();
        await page.getByRole("region", { name: "Market overview" }).getByText("1", { exact: true }).waitFor();
        expect(await dashboard.getAttribute("aria-selected")).toBe("true");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(await pane.getByRole("tab", { name: "Emails (1)" }).isVisible()).toBe(true);
        await dashboard.focus();
        await dashboard.press("End");
        await pane.getByText("Weekly property email", { exact: true }).waitFor();
        const entry = pane.getByRole("link", { name: "Dashboard / Listings", exact: true });
        await entry.waitFor();
        expect(new URL(page.url()).search).toBe("?feed=" + feed);
        await shot("emails");
        await entry.click();
        await yearly.waitFor();
        await page.goBack();
        await entry.waitFor();
        await page.goForward();
        await yearly.waitFor();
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
