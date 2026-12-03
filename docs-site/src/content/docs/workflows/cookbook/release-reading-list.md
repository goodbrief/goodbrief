---
title: "Collect release notes by tag"
description: "Start with two release articles and a tag called Release watch."
---

**Before you start.** Library edit and article read.

1. Start with two release articles and a tag called Release watch.

2. Apply the tag to both items. In a read-authorized client call `list_tags`, copy its returned ID and call `list_articles` with that `tag_id` and `limit: 1`. Check `applied_filters` on the response.

3. Pass the returned `next_cursor` with the same filters until `has_more` is false. Both articles should appear even if neither title contains the tag name. Open one returned URI with `fetch`.

[Retrieve and annotate a complete tagged reading list](/workflows/catalog/collection-read/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/mcpWriteTools.ts`, `api/src/lib/mcpReadTools.ts`.
