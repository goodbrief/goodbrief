---
title: "Authorize each MCP connection separately"
description: "A report writer needs to append an article, while another client may need only to read a tag."
---

A report writer needs to append an article, while another client may need only to read a tag. Giving both clients broad changes would hide that distinction.

## Decision

Discovery filters tools by the individual connection’s grants. Execution checks the grants again and applies the same user and ownership rules as the reader.

## Consequences

Clients can cache discovery results. Refresh after changing a grant, and verify execution with the narrowest operation required.

[Related guide](/mcp/scopes/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/mcpTools.ts`. Behavior reviewed 3 December 2026.
