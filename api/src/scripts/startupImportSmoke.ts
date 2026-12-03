import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
const require = createRequire(import.meta.url), started = performance.now();
await import("../app.js");
if (Object.keys(require.cache).some(path => /\/node_modules\/jsdom\//.test(path))) {
  throw new Error("Content DOM parser must not load during API bootstrap");
}
console.log(JSON.stringify({goodbrief_startup_import_smoke:"passed",duration_ms:Math.round(performance.now()-started)}));
// Auth's bounded-cache timer is intentionally long-lived in the real server.
process.exit(0);
