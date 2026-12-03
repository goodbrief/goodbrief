---
title: "Connect Claude web, Desktop or Claude Code"
description: "Add a remote connector on the web or Desktop, or register an HTTP server with Claude Code."
---

Use the URL shown in [AI Connections](/mcp/connect/) if it differs from the hosted example.

## Web and Desktop

In **Customize → Connectors**, choose **Add custom connector**. Enter GoodBrief and `https://api-app.goodbrief.co/mcp`. Choose automatic registration when offered. In a managed workspace, an administrator may need to enable the connector first. Sign in to GoodBrief, then enable the connector in a conversation. The remote connector uses a hosted callback even when configured from Desktop. GoodBrief accepts the documented `claude.ai` callback.

## Claude Code

```sh
claude mcp add --transport http goodbrief 'https://api-app.goodbrief.co/mcp'
```

Start Claude Code, open `/mcp`, select GoodBrief and authenticate. For an entry shared by your local projects use `--scope user` when adding it. Its loopback `/callback` is supported. [Claude Code MCP guide](https://code.claude.com/docs/en/mcp)

**Compatibility.** Checked against the hosted server on 3 December 2026: discovery metadata and dynamic registration of this client's redirect URI succeed. A signed-in end-to-end run (consent, a tool call and revocation) is still pending for this client.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [Claude remote connector guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
