#!/usr/bin/env bash
# Optional local check. Run from any directory with the pinned Node, installed
# dependencies, PostgreSQL 17 (PG_BIN overrides pg_config --bindir), OpenSSL,
# Chrome and playwright-core (PLAYWRIGHT_MODULE can name its installed path).
# Writes two screenshots and run.log outside the checkout. --api-tests also
# runs the normal API suite against this cluster. No bucket or Firebase service.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
case "${1:-}" in ''|--api-tests) ;; *) exit 2 ;; esac
out="${ARTIFACT_DIR:-../screenshots-$(date +%Y%m%d-%H%M)}"
ARTIFACT_DIR=$(realpath -m "$out")
export ARTIFACT_DIR
case "$ARTIFACT_DIR/" in "$PWD/"*) echo 'Choose an artifact directory outside the checkout.' >&2; exit 2 ;; esac
mkdir "$ARTIFACT_DIR"
exec > >(tee "$ARTIFACT_DIR/run.log") 2>&1
node scripts/check-toolchain.mjs
FIXTURE_DIR=$(mktemp -d)
export FIXTURE_DIR
pgbin=${PG_BIN:-$(pg_config --bindir)}
cleanup() {
  if [[ -f "$FIXTURE_DIR/db/postmaster.pid" ]]; then
    "$pgbin/pg_ctl" -D "$FIXTURE_DIR/db" -m fast -w stop >/dev/null || return 1
  fi
  rm -rf "$FIXTURE_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export PGHOST=127.0.0.1 PGUSER=fixture
PGPORT=$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
export PGPORT
openssl rand -hex 24 > "$FIXTURE_DIR/password"
"$pgbin/initdb" -D "$FIXTURE_DIR/db" -U "$PGUSER" --pwfile="$FIXTURE_DIR/password" \
  --auth=scram-sha-256 --no-locale -E UTF8 >/dev/null
"$pgbin/pg_ctl" -D "$FIXTURE_DIR/db" -l "$FIXTURE_DIR/postgres.log" \
  -o "-h 127.0.0.1 -p $PGPORT -k $FIXTURE_DIR" -w start >/dev/null
PGPASSWORD=$(<"$FIXTURE_DIR/password")
export PGPASSWORD
createdb inline_images
psql -X -q -v ON_ERROR_STOP=1 -d inline_images -f tools/dev/schema.sql >/dev/null
db="postgresql://$PGUSER:$PGPASSWORD@127.0.0.1:$PGPORT"
if [[ ${1:-} == --api-tests ]]; then
  createdb mcp_test
  DATABASE_URL="$db/mcp_test" MCP_TEST_DATABASE_URL="$db/mcp_test" npm --prefix api test -- --maxWorkers=3 --silent
fi
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
  -addext 'subjectAltName=IP:127.0.0.1' -keyout "$FIXTURE_DIR/key.pem" -out "$FIXTURE_DIR/cert.pem" 2>/dev/null
VITE_FIREBASE_API_KEY=local-fixture VITE_FIREBASE_PROJECT_ID=demo-goodbrief-local \
  VITE_FIREBASE_AUTH_DOMAIN=localhost VITE_API_URL='' npm run build -- --outDir "$FIXTURE_DIR/reader"
DATABASE_URL="$db/inline_images" npm --prefix api test -- --config tests/agent-news-images/vitest.config.mjs --reporter=verbose
