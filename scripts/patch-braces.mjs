// Temporary local backport for GHSA-vfj7-8cjw-p6xm; no registry version is
// claimed fixed. Only the exact reviewed 3.0.3 source may be patched.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const sha256 = text => createHash("sha256").update(text).digest("hex");
const guard = "    if (depth > 128) throw new SyntaxError('braces nesting exceeds the GoodBrief safety limit (128)');\n";
export const patches = [
  {
    file: "lib/parse.js",
    sha: "e572166565f15fa6ad9865ae49d678218e32aabfd1b3720f6d0d43d39800d310",
    replacements: [[
      "      stack.push(block);",
      "      if (stack.length >= 128) throw new SyntaxError('braces nesting exceeds the GoodBrief safety limit (128)');\n      stack.push(block);",
      2,
    ]],
  },
  {
    file: "lib/compile.js",
    sha: "dc98f22eee3d511785d92a00758d5f0d48efed5f5813bdecc2de430c529b5c9f",
    replacements: [
      ["  const walk = (node, parent = {}) => {\n", "  const walk = (node, parent = {}, depth = 0) => {\n" + guard, 1],
      ["walk(child, node)", "walk(child, node, depth + 1)", 1],
    ],
  },
  {
    file: "lib/expand.js",
    sha: "41ccc196ebfa7b7781a634e721eb744e4e7bcb54cba427a7e3d6806a1b9e58f7",
    replacements: [
      ["  const walk = (node, parent = {}) => {\n", "  const walk = (node, parent = {}, depth = 0) => {\n" + guard, 1],
      ["walk(child, node)", "walk(child, node, depth + 1)", 1],
    ],
  },
  {
    file: "lib/stringify.js",
    sha: "379f22d77bfa1478341ccd49c5e4267464aabcbba03558bab332aac23fc6f23a",
    replacements: [
      ["  const stringify = (node, parent = {}) => {\n", "  const stringify = (node, parent = {}, depth = 0) => {\n" + guard, 1],
      ["stringify(child)", "stringify(child, {}, depth + 1)", 1],
    ],
  },
];

function replaceExact(source, from, to, count) {
  if (source.split(from).length - 1 !== count) throw new Error("Unexpected braces patch context");
  return source.split(from).join(to);
}

// Exported for regression comparisons against the checksum-verified original.
export function originalSource(source, patch) {
  if (sha256(source) === patch.sha) return source;
  let original = source;
  for (const [from, to, count] of [...patch.replacements].reverse()) {
    original = replaceExact(original, to, from, count);
  }
  if (sha256(original) !== patch.sha) throw new Error("Unexpected braces source: " + patch.file);
  return original;
}

export function patchSource(source, patch) {
  let result = originalSource(source, patch);
  for (const [from, to, count] of patch.replacements) result = replaceExact(result, from, to, count);
  return result;
}

export function enforceBracesPatch(root = process.cwd(), apply = false) {
  const lock = JSON.parse(readFileSync(resolve(root, "package-lock.json"), "utf8"));
  const locations = Object.keys(lock.packages).filter(p => /(^|\/)node_modules\/braces$/.test(p));
  // A graph change needs review, not silently removing or widening the patch.
  if (locations.length !== 1 || locations[0] !== "node_modules/braces") {
    throw new Error("braces dependency layout changed; review/remove the temporary backport");
  }
  const base = resolve(root, locations[0]);
  const pkg = JSON.parse(readFileSync(resolve(base, "package.json"), "utf8"));
  if (pkg.name !== "braces" || pkg.version !== "3.0.3" || lock.packages[locations[0]].version !== "3.0.3") {
    throw new Error("braces version changed; review/remove the temporary backport");
  }
  const entry = readFileSync(resolve(base, "index.js"), "utf8");
  if (sha256(entry) !== "332ea07c7b006361aad12aa994ca75dc1db8e8382b884909e2f38f10b85c88a4") {
    throw new Error("Unexpected braces entry point");
  }
  // Validate all files before any write; partial or unknown modifications fail.
  const updates = patches.map(patch => {
    const path = resolve(base, patch.file);
    const source = readFileSync(path, "utf8");
    return { path, source, patched: patchSource(source, patch) };
  });
  for (const { path, source, patched } of updates) {
    if (source === patched) continue;
    if (!apply) throw new Error("braces safety patch missing; run node scripts/patch-braces.mjs --apply");
    writeFileSync(path, patched);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!["--apply", "--check"].includes(process.argv[2])) throw new Error("Use --apply or --check");
  enforceBracesPatch(process.cwd(), process.argv[2] === "--apply");
  console.log("braces 3.0.3 recursion backport verified (upstream advisory remains open)");
}
