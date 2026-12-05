// Cloud image build only: prove the REAL production install omits unused SDKs,
// while retaining supported authentication/sanitization/archive implementations.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, globSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
// The same dependency check also runs as GitHub's non-root host user (1001).
// Real container builds still use their explicit USER 65532:65532.
assert(process.getuid && process.getuid() !== 0, "Production runtime must remain non-root");
assert(process.getgid && process.getgid() !== 0, "Production runtime group must remain non-root");
assert.deepEqual(globSync(["dist/**/copyRehearsal.js", "dist/**/listingReaderFixture.js"]), [],
  "Production image includes listing test support");
for (const name of ["@google-cloud/secret-manager", "@google-cloud/firestore", "@google-cloud/firestore-api"]) {
  assert.throws(() => require.resolve(name), { code: "MODULE_NOT_FOUND" }, `Unused SDK still installed: ${name}`);
}
for (const name of ["firebase-admin/auth", "@simplewebauthn/server", "@google-cloud/storage", "dompurify", "jsdom", "jszip", "pg", "undici", "svix"]) {
  assert(!require.resolve(name).includes('/lib/node_modules/npm/'), `Application resolved npm's private dependency: ${name}`);
  await import(name);
}
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const installed = Object.keys(lock.packages).filter(path => path && existsSync(`${path}/package.json`)).length;
console.log(JSON.stringify({ goodbrief_production_dependency_smoke: "passed", installed_package_paths: installed,
  unused_sdks: "absent", required_security_storage_parsing_imports: "passed" }));
