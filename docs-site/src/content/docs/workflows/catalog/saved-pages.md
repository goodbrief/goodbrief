---
title: "Save pages and import bookmarks"
description: "Save one URL with ordinary text extraction, or import Feedly board/Pocket HTML exports into collections."
---

Save one URL with ordinary text extraction, or import Feedly board/Pocket HTML exports into collections. Read, tag and optionally include saved pages in recaps.

## When it runs

Manual URL capture, file import or MCP.

## What you can change

Destination, selected files, tags, source visibility and recap participation. Bookmarks are excluded by default.

## From an MCP client

`save_article`, `set_article_tag`, `list_articles`, `fetch`. Bulk archive parsing uses the UI. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Import a synthetic board and retrieve one saved page by its actual tag.

**Source files** `src/components/QuickAddUrl.tsx`, `src/components/BookmarkImporter.tsx`, `api/src/lib/mcpWriteTools.ts`.
