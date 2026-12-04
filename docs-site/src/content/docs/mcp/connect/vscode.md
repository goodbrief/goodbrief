---
title: "Connect VS Code with GitHub Copilot"
description: "Configure a remote HTTP server and select its tools in Copilot agent chat."
---

Replace the example URL below with the server URL shown in [AI Connections](/mcp/connect/).

Merge this entry into `.vscode/mcp.json`, or use **MCP: Open User Configuration** for your profile.

```json
{
  "servers": {
    "goodbrief": {
      "type": "http",
      "url": "https://api.example.com/mcp"
    }
  }
}
```

Start the server from the editor, complete browser authentication and select GoodBrief tools in agent chat. The code accepts the loopback root used by desktop and the exact web redirects `https://vscode.dev/redirect` and `https://insiders.vscode.dev/redirect`.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [VS Code MCP configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)
