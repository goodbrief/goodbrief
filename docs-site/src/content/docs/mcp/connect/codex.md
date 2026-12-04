---
title: "Connect Codex CLI"
description: "Use the remote MCP server entry in Codex and complete PKCE login."
---

Replace the example URL below with the server URL shown in [AI Connections](/mcp/connect/).

In `~/.codex/config.toml`, add the HTTP server:

```toml
[mcp_servers.goodbrief]
url = "https://api.example.com/mcp"
```

Alternatively register it on the command line. Run login if browser authorization is still needed:

```sh
codex mcp add goodbrief --url 'https://api.example.com/mcp'
codex mcp login goodbrief
```

Use `/mcp` to inspect the server. GoodBrief advertises issuer-response support and returns `iss` on the callback, allowing clients that check the issuer to use the plain loopback callback.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [Codex MCP configuration](https://developers.openai.com/codex/mcp)
