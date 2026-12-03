---
title: "Which MCP limits affect retrieval and attachments?"
description: "Check page sizes, content offsets, transport limits and the distinction between inline and staged files."
---

| Operation | Limit or continuation rule |
| --- | --- |
| Common paged reads | Default 25 and up to 100 records where the schema exposes the shared pagination fields. Keep filters unchanged with each cursor. |
| Fetch long content | Use the returned `content_next_offset`. The content limit can be 1,000–50,000 characters per call. |
| Fetch transcript chunks | Use the transcript offset separately. The transcript limit can be 1,000–20,000 characters per call. |
| Small report attachment | Stage up to 128 KiB inline after preparation. |
| Larger report attachment | Follow authorized HTTP upload instructions for up to 100 MiB, then finalize and verify the digest. |
| MCP route body | Requests are bounded at 256 KiB. Transferring large bytes happens separately from the JSON-RPC request. |

An exact total can cost more than returning a page. Keep following continuation state when no total was requested. Limits for generation depend on the selected model and measured inputs. [Full tool schemas](/mcp/tools/) · [Attachment recipe](/workflows/cookbook/report-with-attachment/)

**Implementation** `api/src/routes/mcp.ts`, `api/src/lib/mcpReadTools.ts`, `api/src/lib/mcpWriteTools.ts`.
