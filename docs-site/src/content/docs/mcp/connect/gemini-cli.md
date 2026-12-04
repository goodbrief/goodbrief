---
title: "Connect Gemini CLI"
description: "Select Streamable HTTP with httpUrl and authorize the native loopback callback."
---

Replace the example URL below with the server URL shown in [AI Connections](/mcp/connect/).

Merge this entry into `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "goodbrief": {
      "httpUrl": "https://api.example.com/mcp"
    }
  }
}
```

Restart the CLI and use `/mcp auth goodbrief` when prompted. The `httpUrl` key selects the HTTP transport. The API accepts the CLI’s loopback `/oauth/callback` and compares the literal registered host and suffix when matching a changed loopback port.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [Gemini CLI configuration and OAuth](https://geminicli.com/docs/tools/mcp-server/)
