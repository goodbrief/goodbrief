// Checks the landing page in site/ before an operator deploys it.
// The deployed tree is site/ without README.md, plus public/favicon.ico.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { promisify } from "node:util";

const SITE = new URL("../site/", import.meta.url).pathname;
const read = (p) => readFileSync(join(SITE, p), "utf8");
const DOCS = "https://docs.goodbrief.co";
// The enterprise form's one network call goes to the API origin (and the CSP allows only that).
const API = "https://api-app.goodbrief.co";
const ALLOWED_ORIGINS = new Set([
  "https://goodbrief.co",
  DOCS,
  "https://github.com",
  API,
]);
// Vocabulary identifiers that browsers never fetch.
const VOCABULARY = new Set(["https://schema.org", "http://www.w3.org"]);
const EXPECTED_FILES = [
  "README.md", "_headers", "_redirects", "home.html", "llms.txt", "og.png",
  "open-source/landing.js", "robots.txt", "sitemap.xml",
];

const landingVersion = createHash("sha256").update(readFileSync(join(SITE, "open-source/landing.js"))).digest("hex").slice(0, 12);

function headerBlocks() {
  const blocks = [];
  let path, headers = {};
  const flush = () => { if (path) blocks.push({ path, headers }); path = undefined; headers = {}; };
  for (const line of read("_headers").split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) { flush(); continue; }
    if (!/^\s/.test(line)) { flush(); path = line.trim(); continue; }
    const i = line.indexOf(":");
    headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  flush();
  return blocks;
}

const CSP = `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; connect-src ${API}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

function files(dir = SITE) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [relative(SITE, path)];
  }).sort();
}

function rules() {
  return read("_redirects").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    .map((l) => { const [from, to, status] = l.split(/\s+/); return { from, to, status: Number(status) }; });
}

// Cloudflare Pages: first matching rule wins; "/*" captures the rest as :splat; query strings are kept.
function resolve(path) {
  for (const r of rules()) {
    if (r.from === path) return { status: r.status, to: r.to };
    if (r.from.endsWith("/*") && path.startsWith(r.from.slice(0, -1))) {
      return { status: r.status, to: r.to.replace(":splat", path.slice(r.from.length - 1)) };
    }
  }
}

test("only the reviewed files are deployed", () => {
  assert.deepEqual(files(), [...EXPECTED_FILES].sort());
});

test("every served file has its own 200 rule", () => {
  const rewrites = rules().filter((r) => r.status === 200);
  for (const file of ["/robots.txt", "/favicon.ico", "/open-source/landing.js", "/sitemap.xml", "/llms.txt", "/og.png"]) {
    assert.ok(rewrites.some((r) => r.from === file && r.to === file), file);
    assert.deepEqual(resolve(file), { status: 200, to: file });
  }
  assert.deepEqual(resolve("/"), { status: 200, to: "/home" });
});

test("legacy homepage paths redirect to the apex root", () => {
  for (const p of ["/index.html", "/home", "/open-source", "/open-source/"]) {
    assert.deepEqual(resolve(p), { status: 301, to: "/" });
  }
});

test("docs redirects preserve the path after the docs prefix", () => {
  for (const [from, to] of [
    ["/docs", "/"], ["/docs/", "/"], ["/docs/sources/", "/sources/"],
    ["/docs/start/first-source/", "/start/first-source/"],
  ]) {
    assert.deepEqual(resolve(from), { status: 301, to: DOCS + to });
  }
});

test("unmapped paths fall through without a catch-all", () => {
  assert.ok(!rules().some((r) => r.from === "/*"));
  for (const path of ["/login", "/signup", "/privacy", "/settings", "/terms", "/blog"]) {
    assert.equal(resolve(path), undefined, path);
  }
});

test("redirect targets are same-site paths or use the docs origin", () => {
  for (const r of rules()) {
    if (r.to.startsWith("/")) {
      assert.match(r.to, /^\/(?!\/)/);
      assert.equal(new URL(r.to, "https://goodbrief.co").origin, "https://goodbrief.co");
    } else {
      const target = new URL(r.to);
      assert.equal(target.protocol, "https:");
      assert.equal(target.origin, DOCS, r.to);
    }
    assert.ok([200, 301].includes(r.status));
  }
});

test("security headers are strict and leak nothing", () => {
  const text = read("_headers");
  const global = headerBlocks().find((b) => b.path === "/*");
  assert.ok(global);
  assert.deepEqual(Object.keys(global.headers).sort(),
    ["content-security-policy", "referrer-policy", "strict-transport-security", "x-content-type-options"]);
  assert.equal(global.headers["content-security-policy"], CSP);
  assert.equal(global.headers["x-content-type-options"], "nosniff");
  assert.equal(global.headers["referrer-policy"], "strict-origin-when-cross-origin");
  assert.deepEqual([...text.matchAll(/https?:[^\s;]*/g)].map((m) => m[0]), [API]);
  assert.doesNotMatch(text, /report-uri|report-to|@/i);
});

test("HTML and the landing script revalidate on each visit", () => {
  const revalidate = "public, max-age=0, must-revalidate";
  const blocks = Object.fromEntries(headerBlocks().map((b) => [b.path, b.headers]));
  for (const path of ["/", "/home.html", "/open-source/landing.js"]) {
    assert.equal(blocks[path]?.["cache-control"], revalidate, path);
  }
});

test("page and script reference only allowed origins and make no network calls", () => {
  for (const file of ["home.html", "open-source/landing.js"]) {
    const text = read(file);
    for (const m of text.matchAll(/https?:\/\/[^\s"'<>)`]+/g)) {
      const origin = new URL(m[0]).origin;
      assert.ok(ALLOWED_ORIGINS.has(origin) || VOCABULARY.has(origin), `${file}: unexpected origin ${origin}`);
    }
    assert.doesNotMatch(text, /XMLHttpRequest|sendBeacon|WebSocket|gtag|googletagmanager|analytics/i, file);
    // The only network call is the enterprise form's POST to the API endpoint.
    const calls = text.match(/\bfetch\s*\(/g) || [];
    assert.equal(calls.length, file === "open-source/landing.js" ? 1 : 0, file);
    assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, `${file}: no email addresses`);
  }
  assert.match(read("home.html"), new RegExp(`<script src="/open-source/landing\\.js\\?v=${landingVersion}" defer></script>`));
});

test("robots policy allows crawling and identifies the sitemap", () => {
  assert.equal(read("robots.txt"), "User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nAllow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n\nUser-agent: ClaudeBot\nAllow: /\n\nUser-agent: Claude-SearchBot\nAllow: /\n\nUser-agent: PerplexityBot\nAllow: /\n\nUser-agent: Google-Extended\nAllow: /\n\nSitemap: https://goodbrief.co/sitemap.xml\n");
});

test("sitemap is valid XML and lists only the apex homepage", async () => {
  const { stdout } = await promisify(execFile)("python3", ["-c", `
import sys
from xml.etree import ElementTree

ns = "{http://www.sitemaps.org/schemas/sitemap/0.9}"
root = ElementTree.parse(sys.argv[1]).getroot()
assert root.tag == ns + "urlset"
for loc in root.findall(f"{ns}url/{ns}loc"):
    print(loc.text)
`, join(SITE, "sitemap.xml")]);
  assert.deepEqual(stdout.trim().split("\n"), ["https://goodbrief.co/"]);
});

test("llms.txt links to the docs index", () => {
  const text = read("llms.txt");
  assert.ok(text.includes("(https://docs.goodbrief.co/llms.txt)"));
});

test("site files omit hosted app references", () => {
  for (const file of files().filter((f) => !f.endsWith(".png"))) {
    assert.doesNotMatch(read(file), /(?<![\w-])app\.goodbrief\.co|hosted\s+app|invite[-\s]only/i, file);
  }
});

test("homepage advertises the large share image", () => {
  const html = read("home.html");
  assert.ok(html.includes('<meta property="og:image" content="https://goodbrief.co/og.png">'));
  assert.ok(html.includes('<meta name="twitter:image" content="https://goodbrief.co/og.png">'));
  assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image">'));
});

test("the favicon comes from the application's public directory", () => {
  const icon = readFileSync(new URL("../public/favicon.ico", import.meta.url));
  assert.ok(icon.length > 0);
});

test("share image is a 1200 by 630 PNG", () => {
  const png = readFileSync(join(SITE, "og.png"));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(8), 13);
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
});

test("enterprise form is labelled, capped and carries no recipient", () => {
  const html = read("home.html");
  assert.match(html, /<dialog[^>]*aria-labelledby=/);
  assert.ok(html.includes(`data-endpoint="${API}/api/public/enterprise-interest"`));
  for (const field of ["name", "email", "company", "message"]) {
    assert.match(html, new RegExp(`<label[^>]*for="ei-${field}"`), field);
  }
  assert.match(html, /<textarea[^>]*maxlength="2000"/);
  assert.match(html, /name="website"[^>]*tabindex="-1"/);
  assert.match(html, /used only to reply/i);
});
