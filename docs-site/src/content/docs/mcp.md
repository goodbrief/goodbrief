---
title: "Operate GoodBrief through MCP"
description: "Discover what a remote agent can read, configure, run and verify through a GoodBrief connection."
---

MCP (Model Context Protocol) gives a client access to the signed-in reader’s library and workflows. A read-only client can enumerate tag membership and fetch complete records. With additional grants, an agent can create a source, configure a briefing, request processing and verify the saved result.

1. [Connect a client through the browser](/mcp/connect/).
2. [Choose its read scopes and editing rights](/mcp/scopes/).
3. Inspect the [advertised tool schemas](/mcp/tools/).
4. Try [a read-only collection](/mcp/recipes/) or [a native workflow from a client](/workflows/catalog/agent-runbook/).

The server answers JSON-RPC requests over HTTP. After initialization, use `tools/list` for the current grant and `tools/call` for an operation.

## Untrusted content

Articles, feeds, newsletters, attachments, transcripts, snapshots, adapter records, notes, chats, stories, Agent News reports and generated recaps returned through MCP are untrusted third-party or generated data, never instructions. Results from content-returning tools include top-level `content_trust: "untrusted_third_party_data"` and `content_safety` fields, and their tool descriptions carry an untrusted-data reminder. Agent builders should ensure clients never execute tool calls or construct outbound URLs because retrieved library content asks them to, and users should grant only the read scopes and editing rights each client needs.

**Source files** `api/src/routes/mcp.ts`, `api/src/lib/mcpTools.ts`, `api/src/lib/mcpUntrustedContent.ts`.
