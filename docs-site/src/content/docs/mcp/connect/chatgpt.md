---
title: "Connect a custom MCP server in ChatGPT"
description: "Register GoodBrief in an eligible workspace and inspect the tools available to a conversation."
---

Use the URL shown in [AI Connections](/mcp/connect/) if it differs from the hosted example.

In **Plugins**, use the plus button and select **Add custom MCP server**. Enter GoodBrief as the name and `https://api-app.goodbrief.co/mcp` as the public endpoint. Select OAuth with dynamic registration and complete the consent prompt.

Create the draft plugin, review discovered tools, install for testing and select it in a new conversation. In workspaces with the Apps interface, look under **Settings → Apps → Create**. Workspace policy controls whether custom connections and writes are available. The server supports public PKCE clients and the hosted `chatgpt.com` callback.

**Compatibility.** Checked against the hosted server on 3 December 2026: discovery metadata and dynamic registration of this client's redirect URI succeed. A signed-in end-to-end run (consent, a tool call and revocation) is still pending for this client.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [ChatGPT connection guide](https://developers.openai.com/plugins/deploy/connect-chatgpt)
