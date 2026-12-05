# Handoff

Release A is a three-commit local stack on 235ff1b. The branches are
release-a/115, release-a/122 and release-a/123. The last commit adds the
paged listing reader from 16552e3 to the copy-history commit 19d6dfb.
Settings, recap and listing tools share the MCP registry. Account erasure
includes the recap, issue-copy and listing-cache tables.

The schema appends the listing migrations after the recap block. Follow
the order in docs/adapters.md. PostgreSQL 17.12 produced identical schema
and grant dumps for a fresh install and an upgrade from 6835587. Both
downgrades restored the old catalog and both reapplications matched.

API typecheck and build passed at each step. The combined suites passed
2,679 API tests, 507 frontend tests and 17 install-config tests. The browser
flow passed at 1280 and 390 pixels. Lint had zero errors and 42 warnings.
The docs build checked 40,646 links and assets across 190 pages. Both
staged API image targets passed production dependency and startup imports.

The 9,327-row issue copy kept six articles and 300 published children.
Apply took 5.639 s and rollback took 1.801 s. Replay inserted zero rows
and rollback restored five fingerprints. With 20,000 records, cold first
page p50/p95 was 18.9/24.7 ms and page 390 was 44.5/80.3 ms.

Hosted CI still needs to verify the exact branch heads, including the real
container builds, PostgreSQL 15, pinned Gitleaks and registry checks.
