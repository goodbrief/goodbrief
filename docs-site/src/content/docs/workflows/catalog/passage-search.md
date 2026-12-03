---
title: "Find an exact passage across retained evidence"
description: "Find matches in article text, transcripts, chats and attached documents."
---

Find matches in article text, transcripts, chats and attached documents. In the UI, page the matching records first, then load highlights for visible results. Open the matching page or conversation.

## When it runs

Interactive search or MCP query over owned records.

## What you can change

Query syntax, kind, date, source and tag filters, sort order and additional transcript permission.

## From an MCP client

`search`, `fetch`, `preview_attachment`, `list_article_chat`. Use the revision returned with a file passage to reopen it. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Find a phrase that occurs only in slide notes and reopen its passage.

**Source files** `api/src/lib/articleSearch.ts`, `api/src/lib/mcpReadTools.ts`, `src/hooks/useArticleSearch.ts`.
