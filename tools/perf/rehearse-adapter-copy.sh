#!/usr/bin/env bash
set -euo pipefail
: "${MCP_TEST_DATABASE_URL:?Set a disposable local mcp_test database URL}"
cd "$(dirname "$0")/../../api"
COPY_PERF=1 npm test -- src/adapterEngine/testing/records.integration.test.ts -t 'rehearses a history copy' --reporter=verbose
