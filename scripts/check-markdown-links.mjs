import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const LINK_RE = /\[[^\]]*\]\(([^)]+)\)/g;
const WALK_DIRS = ["docs", ".github", "site", "api", "tools", "infra"];

export function extractRelativeLinks(markdown) {
  const links = [];
  let fenceChar = null;
  let fenceLen = 0;

  for (const line of markdown.split(/\r?\n/)) {
    if (fenceChar) {
      const trimmed = line.trim();
      if (
        trimmed.length >= fenceLen &&
        trimmed.split("").every((ch) => ch === fenceChar)
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }

    const fenceOpen = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceOpen) {
      fenceChar = fenceOpen[1][0];
      fenceLen = fenceOpen[1].length;
      continue;
    }

    const withoutInlineCode = line.replace(/`+[^`]*`+/g, "");
    for (const match of withoutInlineCode.matchAll(LINK_RE)) {
      const inner = match[1].trim();
      if (!inner) continue;
      const raw = inner.startsWith("<") && inner.includes(">")
        ? inner.slice(1, inner.indexOf(">")).trim()
        : inner.split(/\s+/)[0];
      if (!raw || raw.startsWith("#") || raw.startsWith("/") || SCHEME_RE.test(raw)) {
        continue;
      }
      const pathPart = raw.split("#")[0].split("?")[0];
      if (!pathPart) continue;
      links.push({ raw, pathPart });
    }
  }

  return links;
}

export function findMissingLinks(markdown, filePath, exists = existsSync) {
  const baseDir = path.dirname(filePath);
  const missing = [];

  for (const { raw, pathPart } of extractRelativeLinks(markdown)) {
    let decoded = pathPart;
    try {
      decoded = decodeURIComponent(pathPart);
    } catch {
      decoded = pathPart;
    }
    const resolved = path.resolve(baseDir, decoded);
    if (!exists(resolved)) {
      missing.push(raw);
    }
  }

  return missing;
}

function walkMarkdown(dir, skipDir, out) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (full === skipDir) continue;
    if (entry.isDirectory()) {
      walkMarkdown(full, skipDir, out);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.push(full);
    }
  }
}

export function collectMarkdownFiles(rootDir) {
  const files = [];
  const skipDocsSiteSrc = path.join(rootDir, "docs-site", "src");

  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(path.join(rootDir, entry.name));
    }
  }

  const docsSiteReadme = path.join(rootDir, "docs-site", "README.md");
  if (existsSync(docsSiteReadme)) {
    files.push(docsSiteReadme);
  }

  for (const relDir of WALK_DIRS) {
    walkMarkdown(path.join(rootDir, relDir), skipDocsSiteSrc, files);
  }

  return files.sort();
}

function main() {
  const rootDir = process.cwd();
  const files = collectMarkdownFiles(rootDir);
  let checkedLinks = 0;
  const failures = [];

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    checkedLinks += extractRelativeLinks(content).length;
    const missing = findMissingLinks(content, file);
    const rel = path.relative(rootDir, file).split(path.sep).join("/");
    for (const link of missing) {
      failures.push(`${rel}: ${link}`);
    }
  }

  if (failures.length > 0) {
    for (const line of failures) {
      console.error(line);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`Checked ${files.length} Markdown files (${checkedLinks} relative links): all targets exist.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
