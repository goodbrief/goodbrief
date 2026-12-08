# Handoff

Main now includes the client render sanitizer hardening, the ai_actions
requirement for AI-affecting recap MCP writes, and a per-user MCP rate limit.

The rate limit lives in api/src/lib/mcpRateLimit.ts and is enforced in
api/src/routes/mcp.ts before a tool runs. Inside a per-user advisory-lock
transaction, each call counts recent mcp_usage rows over a rolling 60-second
window and inserts a pending row, which is updated to ok or error afterwards.
Limits are 120 calls a minute and 30 write or AI calls a minute per user across
instances. Over-limit calls return HTTP 429 with Retry-After and JSON-RPC
-32029 without running the tool. The 30-day usage summary excludes pending
rows. No schema change. MCP docs and changelog are updated.

Verified: CI green on the PR head, including PostgreSQL integration suites.

Remaining work, decided by the maintainer: role separation for article and
story chat prompts.

This checkpoint describes code and CI state. It is not a release instruction.
