---
title: "Retrieve older evidence beyond the first page"
description: "Call describe_library, choose an allowed history collection and page list_library_records to completion."
---

**Before you start.** Collection-specific reads.

Call `describe_library`, choose an allowed history collection and page `list_library_records` to completion. Use `fetch` and its text offsets to recover the full selected record.

**Check the result.** Look for the final null cursor and assemble all content chunks of the chosen record before parsing its JSON.

[Inspect retained workflow history from an agent](/workflows/catalog/history-read/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/mcpLibraryResources.ts`.
