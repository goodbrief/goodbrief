---
title: "Who schedules an external research report?"
description: "The external client schedules its own research and sends the finished report to an active Agent News channel. GoodBrief stores the report as an article and applies the channel’s recap rules."
answer: "The external client schedules its own research and sends the finished report to an active Agent News channel. GoodBrief stores the report as an article and applies the channel’s recap rules."
---

Resolve a collection, page its members, fetch evidence, synthesize in the client and deliver cited Markdown to a chosen channel. Inspect the returned article and its eligibility for the next edition.

## When it runs

Manual MCP client or external scheduler with scoped reads and delivery access.

## What you can change

Client’s question, model and cadence, source/tag filters, channel and GoodBrief’s editorial rules. The external client supplies links in the Markdown.

## From an MCP client

`list_tags`, `list_articles`, `fetch`, `list_feeds`, `deliver_content`, `list_recaps`. Reuse the same delivery identity and unchanged body after a lost response. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Ask an agent to read a test tag and return a linked briefing on what changed.

**Source files** `api/src/lib/mcpReadTools.ts`, `api/src/lib/mcpWriteTools.ts`, `api/src/lib/agentNews.ts`.
