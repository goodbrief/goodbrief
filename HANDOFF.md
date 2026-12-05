# Handoff

Branch engine-only/remove-off-mode is based on 6835587. Changes are uncommitted.

The API mounts adapter authoring, record reads and queue workers on every start.
Unbound feeds use ordinary ingestion. Shadow bindings preview, active bindings
own publication, and paused bindings retain history. The install schema no
longer defines a deployment-wide engine setting.

Ordinary newsletter retries use a stable article URL and preserve the archive
date. Existing article URLs are reused when the archive or run identifies them.
Older timestamp URLs without that evidence can produce one additional article.

Both typechecks, builds and the API startup smoke passed. PostgreSQL 17 ran
2,568 API tests. All 432 frontend tests, 15 install-config tests and 34 CI
script tests passed. Lint reported 44 warnings and zero errors. The docs build,
MCP reference check and internal link checks passed.

Before upgrading, apply the documented adapter migrations and grants, review
feed bindings, and remove obsolete release inputs together with the version pin.
To roll back, redeploy the previous revision with its matching configuration.
