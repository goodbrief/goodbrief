---
title: "Can I find a passage in an older transcript or document?"
description: "Page through indexed history and open a passage at its saved location."
answer: "Search covers indexed terms across retained history and can return a page or conversation location. Page through matches and open the passage before quoting it."
---

Search indexed terms across retained articles, transcripts, chats and document text. The reader loads matching records first, then passages for visible results. A passage failure can be retried without losing the result list.

With MCP, use `search` for text and `preview_attachment` for a file passage. Keep its revision with the returned offset so a reindex cannot silently change which passage you mean. A chat hit is evidence of a conversation. Verify factual claims against the cited article or page.

[Retrieve an exact tagged collection](/mcp/recipes/) · [Index a document](/processing/documents/)

**Source files** `src/hooks/useArticleSearch.ts`, `api/src/lib/articleSearch.ts`, `api/src/lib/attachmentPreview.ts`.

**Related decisions** [Find records before loading passage highlights](/decisions/search-passages/)
