// Run in cloud CI only, after the explicit patch step; no new test dependencies.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { enforceBracesPatch, originalSource, patches, patchSource } from "./patch-braces.mjs";

const require = createRequire(import.meta.url);
const braces = require("braces");
const isBoundedError = e => e instanceof SyntaxError && /GoodBrief safety limit/.test(e.message);
test("installed backport is complete, checksum-bound and idempotent", () => {
  enforceBracesPatch();
  for (const patch of patches) {
    const installed = readFileSync(resolve("node_modules/braces", patch.file), "utf8");
    assert.equal(patchSource(installed, patch), installed);
    assert.equal(patchSource(originalSource(installed, patch), patch), installed);
    assert.throws(() => patchSource(installed + "\n// unexpected code", patch));
    assert.throws(() => patchSource(installed.replace("128", "1024"), patch));
  }
});

for (const [name, invoke] of [
  ["default compile", value => braces(value)],
  ["expand", value => braces.expand(value)],
  ["stringify", value => braces.stringify(value)],
  ["parse", value => braces.parse(value)],
  ["array input", value => braces(["*.tsx", value])],
  ["create", value => braces.create(value)],
]) {
  test(name + " rejects deeply nested braces and parentheses before stack exhaustion", () => {
    for (const [open, close] of [["{", "}"], ["(", ")"], ["{(", ")}"]]) {
      const repeats = Math.floor(3500 / open.length);
      const pattern = open.repeat(repeats) + "a,b" + close.repeat(repeats);
      assert.ok(pattern.length < 10_000, "exercise depth rejection, not the existing length cap");
      assert.throws(() => invoke(pattern), isBoundedError);
    }
  });
}

for (const name of ["compile", "expand", "stringify"]) {
  test(name + " rejects direct deep ASTs, including direct internal entry points", () => {
    const makeAst = () => {
      const root = { type: "root", nodes: [] };
      let current = root;
      for (let i = 0; i < 3500; i++) {
        const child = { type: "paren", nodes: [], parent: current };
        current.nodes.push(child);
        current = child;
      }
      current.nodes.push({ type: "text", value: "a" });
      return root;
    };
    assert.throws(() => braces[name](makeAst()), isBoundedError);
    assert.throws(() => require("braces/lib/" + name)(makeAst()), isBoundedError);
  });
}

test("ordinary patterns, literals, ranges and nesting preserve behavior", () => {
  assert.deepEqual(braces.expand("src/**/*.{ts,tsx}"), ["src/**/*.ts", "src/**/*.tsx"]);
  assert.deepEqual(braces.expand("{a,{b,c}}"), ["a", "b", "c"]);
  assert.deepEqual(braces.expand("{1..3}"), ["1", "2", "3"]);
  assert.deepEqual(braces.expand("\\{literal\\}"), ["{literal}"]);
  assert.equal(braces.compile("{a,b}"), "(a|b)");
  assert.equal(braces.stringify("{a,{b,c}}"), "{a,{b,c}}");
  assert.doesNotThrow(() => braces.compile("{".repeat(100) + "a,b" + "}".repeat(100)));
  assert.doesNotThrow(() => braces.compile('"' + "{".repeat(3500) + '"'));
  assert.doesNotThrow(() => braces.compile("\\{".repeat(3500)));
});

test("all consumers resolve the hardened copy", () => {
  for (const entry of ["micromatch", "chokidar"]) {
    const consumer = createRequire(require.resolve(entry));
    assert.equal(consumer.resolve("braces"), require.resolve("braces"));
  }
  assert.deepEqual(require("micromatch")(["a.ts", "b.tsx", "c.js"], "*.{ts,tsx}"), ["a.ts", "b.tsx"]);
  assert.throws(() => require("micromatch").braces("{".repeat(3500) + "a,b" + "}".repeat(3500)), isBoundedError);
});

test("actual application Tailwind CSS is byte-identical to unpatched upstream", { timeout: 120_000 }, () => {
  const run = original => {
    const child = spawnSync(process.execPath, ["scripts/braces-css-fixture.mjs", original ? "original" : "patched"], {
      encoding: "utf8", timeout: 55_000, maxBuffer: 16 * 1024 * 1024,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    assert.ok(child.stdout.length > 10_000, "must compare real application CSS");
    return child.stdout;
  };
  assert.equal(run(false), run(true));
});
