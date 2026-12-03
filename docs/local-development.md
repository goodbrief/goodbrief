# Local development

The developer profile uses a local PostgreSQL database and the Firebase Auth emulator.
Use Docker, Node 24.22.3 with bundled npm 11.19.1, Python 3 and Firebase CLI 15.34.1.
Prepare both application workspaces from the repository root:

```sh
node scripts/check-toolchain.mjs
node scripts/dependency-policy.mjs .
node scripts/dependency-policy.mjs api
npm ci --ignore-scripts
(cd api && npm ci --ignore-scripts)
node scripts/patch-braces.mjs --apply
node api/scripts/patch-storage-transport.mjs --apply
python3 tools/dev/start_local.py
```

The launcher initializes the isolated database from `tools/dev/schema.sql`.
Use synthetic content and emulator accounts. See `.env.example` for frontend
configuration. Optional extensions use the [adapter interface](adapters.md).

Run `npm run typecheck`, `npm test` and `npm run build` in each application
workspace. The API integration suites require `MCP_TEST_DATABASE_URL` for
a disposable localhost database named `mcp_test` with database creation rights.
