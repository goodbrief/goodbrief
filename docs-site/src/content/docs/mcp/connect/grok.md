---
title: "Connect a Grok web custom connector"
description: "Check the consumer connector’s registration path and verify discovery with a read-only call."
---

Use the URL shown in [AI Connections](/mcp/connect/) if it differs from the hosted example.

In Grok’s connectors settings, add a custom connector with the remote GoodBrief URL `https://api-app.goodbrief.co/mcp`. Choose browser sign-in. GoodBrief expects public-client registration and an accepted redirect. A client that registers another hosted callback will receive a registration error. Grok web and a locally running agent may use different callbacks.

**Compatibility is unverified for the web connector.** Record the client surface, redirect shape and outcome of a read before relying on an unattended task.

With article reads granted, ask for one item from `list_tags`. If discovery fails, [check the connection](/mcp/troubleshooting/). **Server implementation** `api/src/lib/mcpAuth.ts` and `api/src/routes/mcp.ts`. [Grok connector documentation](https://docs.grok.com/grok/connectors)
