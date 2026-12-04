---
title: "Connect a Grok web custom connector"
description: "Check the consumer connector’s registration path and verify discovery with a read-only call."
---

Replace the example URL below with the server URL shown in [AI Connections](/mcp/connect/).

In Grok’s connectors settings, add a custom connector with the remote GoodBrief URL `https://api.example.com/mcp`. Choose browser sign-in. GoodBrief expects public-client registration and an accepted redirect. A client that registers another hosted callback will receive a registration error. Grok web and a locally running agent may use different callbacks.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [Grok connector documentation](https://docs.grok.com/grok/connectors)
