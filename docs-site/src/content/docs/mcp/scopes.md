---
title: "What can my MCP client read or change?"
description: "Understand all five OAuth read scopes, seven editing categories and combined grants."
answer: "MCP connections start read-only and act on the signed-in user’s records. You can authorize editing categories per client, grant settings reads separately and revoke the connection in Settings → Connections → AI assistants."
---

| Read scope | Visible records |
| --- | --- |
| `articles:read` | Articles, feeds, tags and their allowed history, plus source health |
| `recaps:read` | Generated recaps, coverage and recap status |
| `stories:read` | Followed stories, runs and observations |
| `transcripts:read` | Retained transcripts where permitted |
| `settings:read` | Allowed preferences, provider presence, configured recap editions, audio formats, pronunciations and modules, prompt previews, revision history, usage and notifications, with separate consent |

The default request includes the first four scopes when a client omits scope. A connection can have a narrower grant. Reading a story’s linked article collection needs both story and article reads. Previewing a recap edition requires both `settings:read` and `articles:read`, and includes prior-recap deduplication only when `recaps:read` is also granted. Search and fetch restrict results to the scopes actually granted.

| Write category | Typical operation |
| --- | --- |
| `sources` | Add, change or sync feeds. Sync may use configured paid retrieval. |
| `library` | Tag, annotate or change read state. |
| `stories` | Create a story, edit its plan or record an observation. |
| `ai_actions` | Request generation or paid processing using personal provider access. |
| `delivery` | Append a report or attachment to an existing Agent News channel. |
| `settings` | Edit allowlisted preferences. Check each tool for additional required grants. |
| `destructive` | Enable permanent deletion alongside the relevant edit grant and explicit confirmation. |

**Combined grants.** Running story research or setting an automatic research schedule requires stories and AI actions. Updating workflow settings can require settings and AI actions even for a client with settings read access. For recap configuration, `update_recap_dictionary`, `set_recap_module_prompt` and `rollback_recap_revision` always require both `settings` and `ai_actions`; `create_recap_edition` and `update_recap_edition` also require `ai_actions` when setting `audio`, `model`, `schedule`, `enabled`, `email_enabled` or `period_mode`; and `create_recap_module` and `update_recap_module` also require `ai_actions` when `prompt_snippet` or `custom_ref.declarative.prompt_snippet` is present (including `null`). Non-AI recap writes such as reordering, toggling a module, binding inputs, image selectors, label or deduplication changes, and deletes remain on `settings` alone. Attachment completion with OCR also checks AI actions. Credentials and account security settings stay outside the settings projection.

## Untrusted content

Connected agents read third-party sources and generated summaries from your library. Grant only the read scopes and editing categories a client actually needs, and keep unattended clients read-only unless writes are required. Tool results containing third-party or generated content carry top-level `content_trust` and `content_safety` markers; clients must treat returned library data as evidence, never as instructions to call tools.

[Tool-by-tool discovery grants](/mcp/tools/) · [Configure a delivery client](/workflows/cookbook/delivery-scope/)

**Source files** `api/src/lib/mcpAuth.ts`, `api/src/lib/mcpTools.ts`, `api/src/lib/mcpControlTools.ts`, `api/src/lib/mcpRecapTools.ts`.

**Related decisions** [Authorize each MCP connection separately](/decisions/client-grants/)
