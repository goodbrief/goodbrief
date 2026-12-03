---
title: "Preserve a fact-check alongside the article"
description: "Run fact_check_article on a saved test claim, review its evidence, then save the qualified conclusion with add_article_note."
---

**Before you start.** Library + AI actions for the fact-check, article read for retrieval.

Run `fact_check_article` on a saved test claim, review its evidence, then save the qualified conclusion with `add_article_note`. Read it back with `list_article_notes`.

**Check the result.** Read the saved note back and verify that it remains attached to the article whose claim you checked.

[Recover text, discuss an article or fact-check a claim](/workflows/catalog/article-analysis/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/mcpControlTools.ts`.
