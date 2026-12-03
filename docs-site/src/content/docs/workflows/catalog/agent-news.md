---
title: "Deliver an external research report"
description: "Create an Agent News channel, append a report and retain the reader article."
---

Create an Agent News channel, append a report and retain the reader article. Identical replay for the same channel and delivery identity returns the prior result. Changed content conflicts under that identity. No source poll is involved.

## When it runs

Manual agent delivery or an external client’s own scheduler. Input is authored Markdown and citations.

## What you can change

Agent owns research, model and clock. In GoodBrief choose channel, visibility, pause, priority, placement and recap participation.

## From an MCP client

`add_feed`, `list_feeds`, `deliver_content`, `update_feed`, `fetch`. Delivering uses the delivery grant. Configuring a source needs sources. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Deliver a change report twice and verify that the reader has one article.

**Source files** `api/src/lib/agentNews.ts`, `api/src/lib/mcpWriteTools.ts`, `src/components/AgentNewsManager.tsx`.
