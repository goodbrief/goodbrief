# Handoff

Branch chore/security-dependency-updates is based on main at 43c992f6 and
supersedes Dependabot PR #150 with reviewed security updates for root and api.

Root bumps react-router-dom and react-router to 7.18.5 and updates
typescript-eslint to 8.74.0 with nested minimatch 11.0.10 (root minimatch 3.1.5
is unchanged). Api bumps fast-xml-parser to 5.12.1 and optional
@google-cloud/firestore to 9.4.1 / @google-cloud/firestore-api to 0.7.1,
removing nested google-gax 5.0.8, rimraf, glob and minimatch with no overrides.
security/dependency-policy.json is updated for 2026-12-07; docs-site and
tools/pages-deploy lockfiles are unchanged.

Verified locally: dependency-policy checks across all workspaces, clean npm ci
installs with valid signatures, zero npm audit vulnerabilities, root and api
typecheck, root lint, root and api unit tests, both builds, and api startup
import smoke.

Carried state from main: set-based listing re-pin with operator migration
tools/db/migrations/adapter-listing-repin-fast.up.sql; site/ is the sole
marketing-page source with hashed landing.js URLs and revalidation headers;
enterprise-interest form/route and Markdown link checks are in tree.

Remaining open work: issue #152 (retire one-off migration tools) and issue #39
(self-host install on a separate Google Cloud project).

Next: green PR CI, maintainer merge approval, and a later operator release.
This checkpoint describes this branch; it is not a release instruction.
