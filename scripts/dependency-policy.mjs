// Run before npm ci; standard library only. CI, not the developer laptop.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const workspace = process.argv[2] || '.';
if (!['.', 'api', 'tools/pages-deploy', 'docs-site'].includes(workspace)) throw new Error('Unexpected workspace');
const policy = JSON.parse(readFileSync('security/dependency-policy.json', 'utf8'));
const bytes = readFileSync(`${workspace}/package-lock.json`);
const digest = createHash('sha256').update(bytes).digest('hex');
if (policy.locks[workspace] !== digest) throw new Error('Dependency graph changed: review the complete lockfile diff and explicitly update security/dependency-policy.json');
const lock = JSON.parse(bytes);
if (lock.lockfileVersion !== 3 || !lock.packages?.['']) throw new Error('Expected npm v3 lock');
for (const [path, pkg] of Object.entries(lock.packages)) {
  if (!path) continue;
  if (pkg.link || !/^https:\/\/registry\.npmjs\.org\/[^?#]+$/.test(pkg.resolved || '')
      || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(pkg.integrity || '')) {
    throw new Error(`Unreviewed dependency origin/integrity: ${path}`);
  }
}
console.log(`Reviewed lock and registry integrity policy OK: ${workspace}`);
