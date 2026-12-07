# Handoff

Branch deps/ws-dompurify-security starts from main at db2922f6 (enterprise-interest
form and sender-shape check).

Root and api declare dompurify ^3.5.1 and resolve 3.5.1 (GHSA-hrxw-jjj6-2g2j,
GHSA-qm7q-q8h9-jg8q) and transitive ws 8.23.1 under jsdom (GHSA-37g9-w4hg-h9qr).
Lockfiles were updated minimally, without overrides or a direct ws dependency,
and the optional esbuild 0.28.2 tree in the root lockfile is unchanged.
security/dependency-policy.json records the new root and api digests, reviewed
on 2026-12-07. docs-site and tools/pages-deploy are untouched.

The enterprise-interest card, form, public mail route and connect-src policy
on this main are unchanged by this branch.

Next: fast-forward land this branch, then the listing re-pin change and the
landing-script cache fix, then pin the resulting public commit for release.
