---
title: "Attach, index and preview a document"
description: "Check allowed file type, store original, extract native text and index it."
---

Check allowed file type, store original, extract native text and index it. Preview PDF pages or deck text, tables and speaker notes and navigate from search. Native reindex refreshes extractable text.

## When it runs

Reader upload, MCP finalization or manual reindex of an owned file.

## What you can change

File and parent article, transfer method, native reindex and search query.

## From an MCP client

`prepare_article_attachment`, `upload_article_attachment`, `complete_article_attachment`, `reindex_article_attachment`, `preview_attachment`, `search`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Find a phrase stored only in a synthetic slide’s speaker notes.

**Source files** `api/src/lib/articleAttachments.ts`, `api/src/routes/articleAttachments.ts`, `api/src/lib/pptxText.ts`.
