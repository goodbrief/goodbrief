---
title: "Retrieve and annotate a complete tagged reading list"
description: "Resolve the tag, enumerate filtered articles, verify applied filters and follow every cursor."
---

Resolve the tag, enumerate filtered articles, verify applied filters and follow every cursor. Fetch full text using offsets. Optionally star an item or attach a note with a library grant.

## When it runs

Manual agent request or client-owned schedule. Start with exact tag membership.

## What you can change

Tag intersection, feed, date field and range, read/star state and optional totals. Saved date is the arrival date.

## From an MCP client

`list_tags`, `list_articles`, `fetch`, `create_tag`, `set_article_tag`, `update_article`, `add_article_note`, `list_article_notes`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Retrieve all articles tagged Compatibility and annotate one exception.

**Source files** `api/src/lib/mcpReadTools.ts`, `api/src/lib/mcpWriteTools.ts`, `api/src/lib/boundedReadDb.ts`.
