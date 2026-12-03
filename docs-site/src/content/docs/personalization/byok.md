---
title: "Which provider credentials does a workflow need?"
description: "Match model, retrieval, transcription and speech capabilities to personal credentials."
answer: "GoodBrief uses personal provider credentials for user-initiated and scheduled paid work. Select a route capable of the specific task. A general text model, transcription service and speech-output service serve different steps."
---

| Task | Setup to check |
| --- | --- |
| Read public RSS directly | A reachable feed. Basic intake and reading do not need a model key. |
| Generate a recap or story | A personal model route with the required capability and budget. |
| Analyze native video | A video-capable model. Shared YouTube metadata access is separate from paid analysis. |
| Process podcast audio or narrate | A supported transcription route for a show, or a speech-output route for narration. |
| Poll X or use a retrieval provider | Your own X, Bright Data or Firecrawl credentials as applicable. |

Set provider access in the reader, then check allowed models, caps and usage before enabling automation. MCP clients can inspect allowlisted settings with consent. They cannot retrieve the actual keys.

[Provider budget workflow](/workflows/catalog/budget/) · [Connection permissions](/mcp/scopes/)

**Source files** `api/src/lib/aiModels.ts`, `api/src/lib/mcpControlSchema.ts`, `api/src/lib/xPolicy.ts`.

**Related decisions** [Use personal credentials for reader work](/decisions/personal-keys/)
