---
title: "Recover text, discuss an article or fact-check a claim"
description: "Attempt original text retrieval, optionally request a labeled grounded fallback on failure."
---

Attempt original text retrieval, optionally request a labeled grounded fallback on failure. Chat about the article or ask for a fact-check. Save an annotation when a result should accompany the article.

## When it runs

Explicit action on a saved article in the reader or through MCP.

## What you can change

Per-feed extraction, optional paid provider, chat/fact-check model, question, conversation or selected context.

## From an MCP client

`refresh_article_content`, `summarize_article`, `fact_check_article`, `add_article_note`, `list_article_chat`. The streaming article conversation uses the UI. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Compare a claim with the returned evidence and attach the conclusion as a note.

**Source files** `api/src/routes/articles.ts`, `api/src/lib/articleExtract.ts`, `src/components/ArticleAIChat.tsx`.
