---
title: "GoodBrief MCP tool reference"
description: "Browse API-derived tool descriptions, minimum discovery grants, annotations and JSON input schemas."
---

The reference groups the tools returned by `tools/list` across read scopes and editing grants. Open a tool’s **Input schema** for required fields, enum values, bounds and defaults. Discovery grants control visibility. A particular argument can have further requirements, such as OCR on attachment completion.

- [Read tools](/mcp/tools/read/)
- [Source management](/mcp/tools/sources/)
- [Library edits and files](/mcp/tools/library/)
- [Followed stories](/mcp/tools/stories/)
- [AI actions](/mcp/tools/ai_actions/)
- [Report delivery](/mcp/tools/delivery/)
- [Preferences](/mcp/tools/settings/)
- [Recap edition and module examples](/mcp/recap-tools/)

These schemas come from an installation with an empty adapter registry. An installation can advertise extra newsletter subtypes and library collections. Use its `tools/list` with the reader’s grant to discover the available inputs. With the adapter engine enabled, a connection granted both `articles:read` and `sources` can also propose, test and review definitions. [Adapter authoring](/adapters/authoring/) · [Adapter registration](/adapters/reference/) · [Permissions](/mcp/scopes/)

**Source files** `api/src/lib/mcpTools.ts`. The reference generator imports the same discovery function as the HTTP route.
