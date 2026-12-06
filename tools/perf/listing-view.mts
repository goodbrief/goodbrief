// The integration suite owns and drops its fixture databases.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../../api/", import.meta.url));
if (!process.env.MCP_TEST_DATABASE_URL) throw new Error("Set MCP_TEST_DATABASE_URL to a disposable loopback mcp_test database");
execFileSync("node_modules/.bin/vitest", ["run", "src/adapterEngine/testing/listingPerf.test.ts", "--disableConsoleIntercept"], {
  cwd, stdio: "inherit", env: { ...process.env, LISTING_BENCHMARK: "1" },
});
