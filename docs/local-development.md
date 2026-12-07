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

Run `npm run lint` in the root workspace. Run `npm run typecheck`, `npm test` and `npm run build` in each application
workspace. The API integration suites require `MCP_TEST_DATABASE_URL` for
a disposable localhost database named `mcp_test` with database creation rights.

Hosted authentication recovery snapshots require a dedicated software Cloud
KMS symmetric key in `AUTH_RECOVERY_KMS_KEY`. Grant the backup writer encryption on this key and keep recovery decryption
separate. The Google Cloud install guide uses a dedicated backup job. This
key is not the provider-credential key. Unit tests use synthetic snapshots
and a fake KMS transport; local development needs no cloud key.

The API, recap job and private parser can use installation-specific Cloud Storage
buckets. See the [storage bindings, examples and legacy settings](../docs-site/src/content/docs/self-host/deployment-settings.md#storage-buckets).
Local unit tests exercise these bindings with synthetic storage.

## Privacy checks before pushing

Run `scripts/hooks/install.sh` once per clone to set its local `core.hooksPath`.
Use `GoodBrief` and `maintainer@example.com` as the Git name and address for
new contributions. The reviewed policy in `security/commit-identities.json`
specifies exact, case-sensitive pairs as name, email local part and domain.
The scanner checks both commit headers and every line labeled `Signed-off-by`
or `Co-authored-by` (case-insensitive), including repeated trailers. Write
each identity on one line. Identity findings print the commit SHA and field.

Dependabot's GitHub noreply identity is permitted. On commits with that exact
author, GitHub or Dependabot can be the committer and Dependabot can sign off
with its GitHub support address. Adding a bot or changing a role requires
review of the policy. The existing hashed pairs in
`scripts/scan/neutral-identities.txt` apply to taggers and public file content.

The hook scans commits reachable from the new tip and outside the old tip,
including intermediate changes and merge resolutions. A new branch or tag
scans its full ancestry. For a branch based on existing public history, you
can create the remote branch at the exact public main SHA first, then push
your commits with the hook installed. Create that ref on GitHub (for example
`gh api repos/goodbrief/goodbrief/git/refs -f ref=refs/heads/<branch> -f sha=<main SHA>`),
because a `git push` of a new ref scans its full ancestry again. The hook then checks the update from
that public base. Annotated tags include their names, messages and
taggers. Deleting a ref sends no new objects. Use a full clone and fetch the
remote branch before retrying an update whose old tip is missing. Tags must
resolve to commits. The pinned Gitleaks wrapper needs network access to its
release archive and supports Linux and macOS on x86-64 and ARM64.

To add local checks, point `GB_DENY_FILE` at a UTF-8 file outside the
checkout with one literal per line. Matching ignores case. Diagnostics give
the location and rule. Line zero refers to the filename. A sensitive filename
appears as `<redacted-path>`.

From a clean checkout, run the same privacy checks manually with

```sh
python3 -B -m unittest discover -s scripts/scan -p 'test_*.py'
python3 -B scripts/scan/scan.py tree .
python3 -B scripts/scan/scan.py range origin/main..HEAD
```

The tree command includes ignored and untracked files. Run it before
installing dependencies. Exit codes are 0 for clean, 1 for findings and 2
for an incomplete scan. Both nonzero codes block a push.
