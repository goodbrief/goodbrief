---
title: "Connect VS Code with GitHub Copilot"
description: "Configure a remote HTTP server and select its tools in Copilot agent chat."
---

Use the URL shown in [AI Connections](/mcp/connect/) if it differs from the hosted example.

Merge this entry into `.vscode/mcp.json`, or use **MCP: Open User Configuration** for your profile.

```json
{
  "servers": {
    "goodbrief": {
      "type": "http",
      "url": "https://api-app.goodbrief.co/mcp"
    }
  }
}
```

Start the server from the editor, complete browser authentication and select GoodBrief tools in agent chat. The code accepts the loopback root used by desktop and the exact web redirects `https://vscode.dev/redirect` and `https://insiders.vscode.dev/redirect`.

**Compatibility.** Checked against the hosted server on 3 December 2026: discovery metadata and dynamic registration of this client's redirect URI succeed. A signed-in end-to-end run (consent, a tool call and revocation) is still pending for this client.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [VS Code MCP configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)
