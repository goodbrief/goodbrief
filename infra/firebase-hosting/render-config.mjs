// Read the Vite build's rendered Pages headers. This only formats local JSON.
import { readFileSync } from "node:fs";

const headers = [];
let rule;
for (const line of readFileSync(process.argv[2] ?? "dist/_headers", "utf8").split(/\r?\n/)) {
  if (!line.trim() || line.trimStart().startsWith("#")) continue;
  if (line.startsWith("/")) {
    const source = { "/*": "**", "/assets/*": "/assets/**" }[line];
    if (!source) throw new Error("Unmapped reader header path in _headers");
    rule = { source, headers: [] };
    headers.push(rule);
    continue;
  }
  const match = /^\s+([\w-]+): (.+)$/.exec(line);
  if (!rule || !match || line.includes("{{")) throw new Error("Expected rendered dist/_headers");
  rule.headers.push({ key: match[1], value: match[2] });
}
if (!headers.length) throw new Error("Expected rendered dist/_headers");

// Hosting matches the original URL before SPA rewrites. Revalidate the shell,
// service worker and manifest, including deep links that resolve to index.html.
const reader = "!/assets/**";
headers.push({ source: reader, headers: [{ key: "Cache-Control", value: "no-cache" }] });
const hosting = {
  public: "dist",
  // Include only the reporting file from the reader's hidden paths.
  ignore: [
    "firebase.json", ".!(well-known){,/**}", "*/**/.*{,/**}",
    ".well-known/{.*,!(security.txt)}{,/**}", "**/node_modules/**", "_headers", "_redirects",
  ],
  headers,
  rewrites: [{ source: reader, destination: "/index.html" }],
};
process.stdout.write(JSON.stringify({ hosting }, null, 2) + "\n");
