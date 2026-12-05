---
title: "How do I read a complete record from MCP?"
description: "Discover permitted history collections, enumerate records, then fetch and assemble their full content."
---

Use `describe_library` to find accessible collections and supported filters. Select a collection and call `list_library_records`. The page contains previews. Continue with its cursor until completion if the task depends on the whole set.

For a selected URI, call `fetch`. A history record with `content_format: "json"` can be split across calls. Concatenate content chunks in order until the next offset is null before parsing the JSON. Keep transcript continuation separate from article text. A read-time budget error means the operation was incomplete.

The reader uses typed user operations. MCP exposes scoped operations with ownership checks and allowlisted results. The app’s server-side code resolves the user from authentication. [Read scopes](/mcp/scopes/) · [History recipe](/workflows/cookbook/full-history/)

**Implementation** `src/lib/http.ts`, `api/src/lib/mcpLibraryResources.ts`, `api/src/lib/mcpReadTools.ts`.

## Adapter records

With `articles:read`, use `list_library_records` with `collection: "adapter_record"`.
An optional `query` searches the definition's indexed text projection. Scope numeric
`gte`/`lte` and text `eq`/`contains`/`in` filters with `binding_id` or `feed_id`.
For example, `filters: [{"field":"quantity","op":"gte","value":3}]` requires a
filterable quantity. Use inclusive `since` and exclusive `until` (or `before`) with
zoned ISO timestamps. Omit the dates to search full history. Use `include_total: true`
for the exact count and follow `next_cursor` with a limit up to 100. Global
`search` honors `include_in_search`. The owner's collection includes opted-out bindings.
