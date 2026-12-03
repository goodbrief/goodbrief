import assert from "node:assert/strict";
import test from "node:test";
import { blockingPackages } from "./security-audit.mjs";

const lock = { packages: {
  "node_modules/leftpad": { version: "1.0.0" },
  "node_modules/picomatch": { version: "4.0.7", dev: true },
  "node_modules/optional-tool": { version: "1.0.0", devOptional: true },
}};

test("only critical production installs block", () => {
  const failures = blockingPackages({
    leftpad: { severity: "critical", nodes: ["node_modules/leftpad"] },
    picomatch: { severity: "critical", nodes: ["node_modules/picomatch"] },
    "optional-tool": { severity: "critical", nodes: ["node_modules/optional-tool"] },
    braces: { severity: "high", nodes: ["node_modules/leftpad"] },
  }, lock);
  assert.deepEqual(failures, ["leftpad"]);
});

test("a critical dev dependency stays report-only even without node paths", () => {
  assert.deepEqual(blockingPackages({
    picomatch: { severity: "critical" },
  }, lock), []);
});
