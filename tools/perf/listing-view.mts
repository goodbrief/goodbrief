// Run from the checkout with Node and the locked API dependencies installed.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";

const api = fileURLToPath(new URL("../../api/", import.meta.url));
const base = "68355874f68a477c9b12529f80feac9af25cb130";
const moduleName = ".perf-before-" + randomUUID() + ".ts";
const path = join(api, "src/adapterEngine", moduleName);
const db = new URL(process.env.MCP_TEST_DATABASE_URL || "about:blank");
if (!["127.0.0.1", "localhost"].includes(db.hostname) || db.pathname !== "/mcp_test" || db.search) {
  throw new Error("Set MCP_TEST_DATABASE_URL to a disposable loopback mcp_test database");
}
const before = execFileSync("git", ["show", base + ":api/src/adapterEngine/recordView.ts"], { cwd: api });
const dir = mkdtempSync(join(tmpdir(),"listing-timings-"));
const report = join(dir,"timings.json");
writeFileSync(path, before, { flag: "wx" });
try {
  execFileSync(join(api, "node_modules/.bin/vitest"), ["run", "src/adapterEngine/testing/listingPerf.test.ts"], {
    cwd: api, stdio: "inherit", env: { ...process.env, LISTING_TIMINGS_PATH:report,LISTING_BEFORE_MODULE: moduleName, ADAPTER_ENGINE: "on" },
  });
  const result = JSON.parse(readFileSync(report,"utf8"));
  console.log("Before (time to failure in ms)",result.failures);
  console.table(result.metrics);
} finally { unlinkSync(path); rmSync(dir,{recursive:true}); }
