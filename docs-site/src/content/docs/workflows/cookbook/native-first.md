---
title: "Recover an article from an excerpt"
description: "Use refresh_article_content and inspect what was saved."
---

**Before you start.** Library. The fallback also requires AI actions.

Use `refresh_article_content` and inspect what was saved. If extraction failed and a generated account is desired, run `summarize_article` and check its provenance.

**Check the result.** Inspect the updated content’s provenance before quoting it. A generated fallback should be identifiable when original extraction failed.

[Recover text, discuss an article or fact-check a claim](/workflows/catalog/article-analysis/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/routes/articles.ts`.
