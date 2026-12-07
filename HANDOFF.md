# Handoff

Branch deps/ws-dompurify-advisories starts from origin/main at 6e87682 and
replaces Dependabot PRs 15 and 16 with a single reviewed security update.

Both root and api workspaces now declare dompurify ^3.5.1 and resolve
dompurify 3.5.1 (fixing GHSA-hrxw-jjj6-2g2j and GHSA-qm7q-q8h9-jg8q) and
transitive ws 8.23.1 under jsdom (fixing GHSA-37g9-w4hg-h9qr). Both
lockfiles were updated minimally without overrides or direct ws entries,
preserving the optional esbuild 0.28.2 tree in the root lockfile.
security/dependency-policy.json records the new SHA-256 lockfile digests
for root and api reviewed on 2026-12-07. @types/dompurify remains unchanged
as a compatible stub, and docs-site and tools/pages-deploy are untouched.

Dependency policy checks passed for all four workspaces. Clean
npm ci --ignore-scripts installs, npm audit signatures, security audits,
frontend typecheck, lint, tests and build, API typecheck, tests against
disposable PostgreSQL, build, startup and staged production dependency
smoke checks, CI script tests and privacy scans passed locally. Local
verification used Node 24.22.1 and npm 11.21.1, so check-toolchain.mjs and
npm-attestation.test.mjs require CI's pinned Node 24.22.3 and npm 11.19.1.

Remaining work: push this branch, open the pull request for pinned-toolchain
CI and review, land on main, and close superseded Dependabot PRs 15 and 16.
