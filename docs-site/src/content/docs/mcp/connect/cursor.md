---
title: "Connect Cursor"
description: "Add the GoodBrief remote HTTP URL in Cursor’s MCP server configuration."
---

Use the URL shown in [AI Connections](/mcp/connect/) if it differs from the hosted example.

Use the MCP settings panel or merge this entry into `~/.cursor/mcp.json`. Project-specific configuration goes in `.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "goodbrief": {
      "url": "https://api-app.goodbrief.co/mcp"
    }
  }
}
```

Open the server entry and complete browser sign-in. The API accepts the Cursor hosted redirects, its native MCP callback and a loopback `/callback`. GoodBrief’s AI Connections panel can also provide the configuration snippet.

**Compatibility.** Checked against the hosted server on 3 December 2026: discovery metadata and dynamic registration of this client's redirect URI succeed. A signed-in end-to-end run (consent, a tool call and revocation) is still pending for this client.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [Client MCP documentation](https://cursor.com/docs/mcp)
