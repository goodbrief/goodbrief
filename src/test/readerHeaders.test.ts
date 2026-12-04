import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "reader-headers-"));
  await writeFile(path.join(root, "index.html"), '<script type="module" src="/entry.js"></script>');
  await writeFile(path.join(root, "entry.js"), 'document.body.dataset.api = import.meta.env.VITE_API_URL || "same-origin"; document.body.dataset.zone = import.meta.env.VITE_SCHEDULE_TIME_ZONE');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function buildReader(api: string | undefined, zone?: string) {
  const env = { ...process.env };
  if (api === undefined) delete env.VITE_API_URL;
  else env.VITE_API_URL = api;
  if (zone === undefined) delete env.VITE_SCHEDULE_TIME_ZONE;
  else env.VITE_SCHEDULE_TIME_ZONE = zone;
  await promisify(execFile)(process.execPath, [path.resolve("node_modules/vite/bin/vite.js"),
    "build", root, "--config", path.resolve("vite.config.ts")], { env });
  const dist = path.join(root, "dist");
  const scripts = await readdir(path.join(dist, "assets"));
  const bundle = scripts.find(file => file.endsWith(".js"));
  return Promise.all([readFile(path.join(dist, "_headers"), "utf8"), readFile(path.join(dist, "assets", bundle!), "utf8")]);
}

it("preserves default reader request and CSP report destinations in the built files", async () => {
  for (const value of [undefined, ""]) {
    const [headers, bundle] = await buildReader(value);
    expect(bundle).toContain("same-origin");
    expect(headers).toContain(" https://api-app.goodbrief.co ");
    expect(headers).toContain("report-uri https://api-app.goodbrief.co/api/security-reports/csp;");
    expect(headers).toContain('Reporting-Endpoints: goodbrief-csp="https://api-app.goodbrief.co/api/security-reports/csp"');
  }
});

it("embeds the same configured API origin in the reader and security headers", async () => {
  const origin = "https://api.example.net:8443";
  const [headers, bundle] = await buildReader(origin + "/");
  expect(bundle).toContain(origin);
  expect(headers).toContain(" " + origin + " ");
  expect(headers).toContain(`report-uri ${origin}/api/security-reports/csp;`);
  expect(headers).toContain(`Reporting-Endpoints: goodbrief-csp="${origin}/api/security-reports/csp"`);
  expect(headers).not.toContain("{{");
  expect(headers).not.toContain("api-app.goodbrief.co");
});

it("rejects invalid VITE_API_URL before emitting the reader", async () => {
  await expect(buildReader("https://api.example.net;")).rejects.toThrow(/VITE_API_URL: expected an HTTPS origin/);
});

it("embeds Europe/Zurich in the reader for an unset or empty scheduling zone", async () => {
  for (const zone of [undefined, ""]) {
    const [, bundle] = await buildReader(undefined, zone);
    expect(bundle).toContain("Europe/Zurich");
  }
});

it("embeds the configured scheduling zone and rejects an invalid VITE_SCHEDULE_TIME_ZONE", async () => {
  const [, bundle] = await buildReader(undefined, "America/New_York");
  expect(bundle).toContain("America/New_York");
  await expect(buildReader(undefined, "Invalid/Zone")).rejects.toThrow("Invalid deployment setting VITE_SCHEDULE_TIME_ZONE: expected an IANA time zone");
});

it("renders Firebase Hosting from the built Pages headers for the example and custom API origins", async () => {
  const example = JSON.parse(await readFile("infra/firebase-hosting/firebase.example.json", "utf8"));
  for (const origin of ["https://api.example.com", "https://api.example.net:8443"]) {
    const [pages] = await buildReader(origin);
    const { stdout } = await promisify(execFile)(process.execPath, [
      "infra/firebase-hosting/render-config.mjs", path.join(root, "dist/_headers"),
    ]);
    const config = JSON.parse(stdout);
    if (origin === "https://api.example.com") expect(config).toEqual(example);
    const { hosting } = config;
    const sources: Record<string, string> = { "/*": "**", "/assets/*": "/assets/**" };
    // Compare every key and full value, including CSP report destinations.
    for (const block of pages.trim().split(/\n\s*\n/)) {
      const [path, ...lines] = block.split("\n");
      const rule = hosting.headers.find((r: { source: string }) => r.source === sources[path]);
      expect(rule.headers.map(({ key, value }: { key: string; value: string }) => key + ": " + value)).toEqual(lines.map(l => l.trim()));
    }
    expect(hosting.headers).toContainEqual({ source: "!/assets/**", headers: [{ key: "Cache-Control", value: "no-cache" }] });
    expect(hosting.rewrites).toEqual([{ source: "!/assets/**", destination: "/index.html" }]);
  }
});
