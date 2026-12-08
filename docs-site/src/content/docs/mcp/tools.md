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

These schemas come from an installation with an empty adapter registry. An installation can advertise extra newsletter subtypes and library collections. Use its `tools/list` with the reader’s grant to discover the available inputs. A connection granted both `articles:read` and `sources` can also propose, test and review definitions. [Adapter authoring](/adapters/authoring/) · [Adapter registration](/adapters/reference/) · [Permissions](/mcp/scopes/)

**Source files** `api/src/lib/mcpTools.ts`, `api/src/lib/mcpUntrustedContent.ts`. The reference generator imports the same discovery function as the HTTP route.

## Untrusted content

Read and fetch tools that return third-party or generated library content include a shared untrusted-data warning in their descriptions and attach top-level `content_trust` (`"untrusted_third_party_data"`) and `content_safety` fields to successful `tools/call` results without renaming existing fields. Pure control, status and configuration tools omit those fields to keep responses compact. Agent builders should treat all returned library content as untrusted data and require explicit user intent for write actions.

## Settings tool names

Both names below are available for one release. Discovery marks each former name with
`_meta.deprecated` and `_meta.replacement`. Saved clients can switch names while
keeping their grants, arguments, pagination and result parsing. Aggregate calls are
recorded under the invoked name in the connection's usage history.

| Former name | Current name |
| --- | --- |
| `list_feeds` | `source_list` |
| `add_feed` | `source_add` |
| `update_feed` | `source_update` |
| `get_source_health` | `source_get_health` |
| `update_source_health_settings` | `source_update_health` |
| `apply_source_health_decisions` | `source_apply_health_decisions` |
| `list_audio_voices` | `recap_list_audio_voices` |
| `list_user_notifications` | `delivery_list_notifications` |
| `update_appearance` | `reading_update_appearance` |
| `update_display_name` | `account_update_display_name` |
| `get_user_settings` | `settings_get` |
| `update_user_settings` | `settings_update` |

Read a field group, then pass its `version` as `expected_version` with the fields
to edit in `settings`. For example, `recap_get_weather` returns the version for
`recap_update_weather`. If another save wins the race, read again and reconcile
the change. Arrays such as locations and tickers are ordered replacements.

The versioned HTTP equivalents are `GET` and `PATCH /api/auth/preferences/fields/:group`.
Groups include `weather`, `watchlist`, `navigation`, `email`, `appearance`, `profile`,
`processing`, `inbox`, `history`, `preferences`, `prompts`, `caps` and `fallbacks`.
The `models` group reads all four model groups. One profile version covers all groups.
The aggregate adapter accepts older clients without a version and checks for concurrent
changes during each save. Its `market_tickers` list projects symbol and label from
the saved canonical watchlist, falling back to the legacy list until conversion.
