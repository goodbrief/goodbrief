---
title: "Connect Codex CLI"
description: "Use the remote MCP server entry in Codex and complete PKCE login."
---

Use the URL shown in [AI Connections](/mcp/connect/) if it differs from the hosted example.

In `~/.codex/config.toml`, add the HTTP server:

```toml
[mcp_servers.goodbrief]
url = "https://api-app.goodbrief.co/mcp"
```

Alternatively register it on the command line. Run login if browser authorization is still needed:

```sh
codex mcp add goodbrief --url 'https://api-app.goodbrief.co/mcp'
codex mcp login goodbrief
```

Use `/mcp` to inspect the server. GoodBrief advertises issuer-response support and returns `iss` on the callback, allowing clients that check the issuer to use the plain loopback callback.

**Compatibility.** Checked against the hosted server on 3 December 2026 with Codex CLI 0.170.0: the 401 challenge, metadata discovery, dynamic registration with the plain loopback `/callback`, and the PKCE authorization handoff to the GoodBrief consent screen all succeed. A signed-in end-to-end run (consent, a tool call and revocation) is still pending.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [Codex MCP configuration](https://developers.openai.com/codex/mcp)
