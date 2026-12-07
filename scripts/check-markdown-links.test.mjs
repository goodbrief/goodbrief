import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { findMissingLinks } from "./check-markdown-links.mjs";

const DOC_PATH = path.resolve("/repo/docs/guide.md");
const EXISTING = new Set([
  path.resolve("/repo/docs/other.md"),
  path.resolve("/repo/README.md"),
]);
const exists = (target) => EXISTING.has(target);

test("existing relative link passes", () => {
  const md = "See [other](other.md) and [root](../README.md#overview).";
  assert.deepEqual(findMissingLinks(md, DOC_PATH, exists), []);
});

test("missing relative link fails", () => {
  const md = "See [broken](missing.md#section).";
  assert.deepEqual(findMissingLinks(md, DOC_PATH, exists), ["missing.md#section"]);
});

test("scheme, fragment and root-relative links are ignored", () => {
  const md = [
    "[web](https://example.com/docs)",
    "[mail](mailto:security@example.com)",
    "[anchor](#local-heading)",
    "[site](/mcp/connect/)",
  ].join("\n");
  assert.deepEqual(findMissingLinks(md, DOC_PATH, exists), []);
});

test("link inside a fenced code block is ignored", () => {
  const md = [
    "```markdown",
    "[example](does-not-exist.md)",
    "```",
    "~~~md",
    "[another](also-missing.md)",
    "~~~",
  ].join("\n");
  assert.deepEqual(findMissingLinks(md, DOC_PATH, exists), []);
});
