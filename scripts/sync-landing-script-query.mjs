#!/usr/bin/env node
// Writes the content hash of site/open-source/landing.js into the homepage script URL.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const script = new URL("site/open-source/landing.js", root);
const page = new URL("site/home.html", root);
const version = createHash("sha256").update(readFileSync(script)).digest("hex").slice(0, 12);
const html = readFileSync(page, "utf8");
const tag = `<script src="/open-source/landing.js?v=${version}" defer></script>`;
const next = html.replace(/<script src="\/open-source\/landing\.js(?:\?v=[0-9a-f]+)?" defer><\/script>/, tag);
if (!next.includes(tag)) {
  throw new Error("homepage is missing the landing script tag");
}
if (next !== html) writeFileSync(page, next);
process.stdout.write(`${version}\n`);
