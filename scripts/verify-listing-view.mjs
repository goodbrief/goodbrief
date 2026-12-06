// From the repo root: node scripts/verify-listing-view.mjs
// NODE_PATH may point at an existing Playwright installation's node_modules.
// PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH may point at an installed Chromium.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { verifyWidth } from "./verify/listing-browser.mjs";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const apiRequire = createRequire(join(root, "api/package.json"));
let playwright;
let playwrightVersion;
for (const pkg of ["playwright", "playwright-core"]) {
  let entry;
  try {
    entry = require.resolve(pkg);
  } catch (err) {
    if (err.code === "MODULE_NOT_FOUND") continue;
    throw err;
  }
  playwright = require(entry);
  playwrightVersion = require(pkg + "/package.json").version;
  break;
}
if (!playwright) {
  console.log("SKIP listing view: Playwright missing. Set NODE_PATH to an existing installation's node_modules.");
  process.exit(0);
}

const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const dir = join("/workspace/screenshots/listing-view", new Date().toISOString().slice(0, 10) + "-" + sha);
mkdirSync(dir, { recursive: true });
const logfile = join(dir, "verification.log");
writeFileSync(logfile, "");
function log(line) {
  console.log(line);
  appendFileSync(logfile, line + "\n");
}
let assertions = 0;
function check(actual, expected, message) {
  assert.deepStrictEqual(actual, expected, message);
  assertions++;
}

async function assets() {
  const { build } = await import("vite");
  const styles = join(root, "src/index.css");
  const bundle = await build({
    root, configFile: false, envFile: false, publicDir: false, logLevel: "error",
    resolve: { alias: { "@": join(root, "src") } },
    plugins: [{ name: "offline-reader-fonts", enforce: "pre", transform(css, id) {
      if (id === styles) return css.replace(/^@import url\('[^'\n]+\?family=[^'\n]*'\);/, "");
    } }],
    build: { write: false, target: "esnext", rolldownOptions: { input: join(root, "scripts/verify/listing-view.tsx") } },
  });
  const files = new Map();
  let script, stylesheet;
  for (const part of bundle.output) {
    if (part.type === "chunk") {
      files.set("/" + part.fileName, { body: part.code, contentType: "application/javascript" });
      if (part.isEntry) script = part.fileName;
    } else if (part.fileName.endsWith(".css")) {
      files.set("/" + part.fileName, { body: part.source, contentType: "text/css" });
      stylesheet = part.fileName;
    }
  }
  check(Boolean(script && stylesheet), true, "harness entry and reader stylesheet");
  files.set("/", { contentType: "text/html", body: `<!doctype html><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Listing verification</title>
    <link rel="icon" href="data:,"><link rel="stylesheet" href="/${stylesheet}">
    <main id="root" style="padding:16px"></main><script type="module" src="/${script}"></script>` });
  return files;
}

async function run() {
  const { tsImport } = apiRequire("tsx/esm/api");
  const { fixtures, computeListingView } = await tsImport("./verify/listing-fixtures.mjs", import.meta.url);
  const samples = fixtures(check);
  const files = await assets();
  // The document and recorded HTTPS images share one in-memory origin. Every
  // reply is local; there is no server, DNS lookup, or continued request.
  const origin = samples.alerts.deps.network.allowedOrigins[1];
  const images = new Set(samples.alerts.records.map(row => row.hero));
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="128"><rect width="100%" height="100%" fill="#e5e4df"/><text x="50%" y="54%" text-anchor="middle" fill="#454440" font-family="sans-serif">Fixture image</text></svg>';
  const { chromium } = playwright;
  const systemChrome = ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"].find(existsSync);
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (existsSync(chromium.executablePath()) ? chromium.executablePath() : systemChrome);
  const browser = await chromium.launch({ executablePath });
  try {
    log(`HEAD ${sha} | Playwright ${playwrightVersion} | Chromium ${browser.version()} | ${dir}`);
    for (const width of [1280, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 840 }, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block", reducedMotion: "reduce" });
      const unexpected = [];
      await context.route("**/*", async route => {
        const req = route.request();
        const url = new URL(req.url());
        if (req.method() === "GET" && url.origin === origin) {
          if (images.has(url.href)) return route.fulfill({ body: image, contentType: "image/svg+xml" });
          if (url.pathname === "/fixture.json") {
            const scenario = new URL(req.frame().url()).searchParams.get("sample");
            if (Object.hasOwn(samples, scenario)) return route.fulfill({ json: samples[scenario] });
          }
          if (files.has(url.pathname)) return route.fulfill(files.get(url.pathname));
        }
        unexpected.push(req.resourceType());
        await route.abort();
      });
      await context.routeWebSocket("**/*", socket => { unexpected.push("websocket"); socket.close(); });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await verifyWidth(page, width, samples, computeListingView, check, async (page, name, fullPage, detail) => {
        await page.screenshot({ path: join(dir, name + ".png"), fullPage, animations: "disabled" });
        log(name + ".png  " + detail);
      });
      check(await page.getByRole("tab", { name: /^Emails/ }).count(), 0, "authoring preview has no feed navigation");
      check(await page.locator('[role="dialog"]').count(), 0, "authoring preview stays inline");
      await context.close();
      check(unexpected, [], width + " unexpected requests");
      log(width + "px passed with zero browser errors and zero outbound requests");
    }
    log(`PASS ${assertions} assertions`);
  } finally {
    await browser.close();
  }
}
try { await run(); } catch (err) {
  log("FAIL after " + assertions + " assertions\n" + (err.stack ?? err));
  process.exitCode = 1;
}
