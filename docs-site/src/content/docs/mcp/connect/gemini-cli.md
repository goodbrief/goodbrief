---
title: "Connect Gemini CLI"
description: "Select Streamable HTTP with httpUrl and authorize the native loopback callback."
---

Use the URL shown in [AI Connections](/mcp/connect/) if it differs from the hosted example.

Merge this entry into `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "goodbrief": {
      "httpUrl": "https://api-app.goodbrief.co/mcp"
    }
  }
}
```

Restart the CLI and use `/mcp auth goodbrief` when prompted. The `httpUrl` key selects the HTTP transport. The API accepts the CLI’s loopback `/oauth/callback` and compares the literal registered host and suffix when matching a changed loopback port.

**Compatibility.** Checked against the hosted server on 3 December 2026: discovery metadata and dynamic registration of this client's redirect URI succeed. A signed-in end-to-end run (consent, a tool call and revocation) is still pending for this client.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [Gemini CLI configuration and OAuth](https://geminicli.com/docs/tools/mcp-server/)
