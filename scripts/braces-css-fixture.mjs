// CI-only compatibility fixture. Original code is loaded solely to compare
// trusted repository CSS, never for untrusted patterns or deploy builds.
import Module, { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { patches, originalSource } from "./patch-braces.mjs";

if (process.env.CI !== "true") throw new Error("CSS comparison is cloud-CI-only");
if (!["original", "patched"].includes(process.argv[2])) throw new Error("Expected original or patched");
if (process.argv[2] === "original") {
  const loader = Module._extensions[".js"];
  const files = new Map(patches.map(p => [resolve("node_modules/braces", p.file), p]));
  Module._extensions[".js"] = (module, filename) => {
    const patch = files.get(filename);
    if (!patch) return loader(module, filename);
    module._compile(originalSource(readFileSync(filename, "utf8"), patch), filename);
  };
}
process.argv = [process.execPath, "tailwindcss", "-i", "src/index.css", "-c", "tailwind.config.ts"];
createRequire(import.meta.url)("tailwindcss/lib/cli.js");
