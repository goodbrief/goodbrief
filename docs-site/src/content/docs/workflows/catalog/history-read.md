---
title: "Inspect retained workflow history from an agent"
description: "Discover allowed collections, page previews and fetch full records."
---

Discover allowed collections, page previews and fetch full records. Use returned cursors/offsets for transcripts, prompt/configuration revisions, evidence or usage where granted.

## When it runs

On-demand scoped MCP read or a client’s periodic export.

## What you can change

Collection, requested scopes, supported filters/query and page size. Client owns export and storage.

## From an MCP client

`describe_library`, `list_library_records`, `fetch`, `list_story_runs`, `list_user_notifications`. Protocol discovery advertises tools. Saved prompts are application records. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Trace a story configuration change back to its retained revision.

**Source files** `api/src/lib/mcpLibraryResources.ts`, `api/src/lib/mcpReadTools.ts`, `api/src/routes/mcp.ts`.
