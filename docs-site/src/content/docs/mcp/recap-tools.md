---
title: "Recap configuration tools"
description: "Arguments, grants, aliases, examples and errors for edition, module, preview and history calls."
---

Both spellings in each row call the same service with the signed-in owner. Send the example object as `params.arguments` in a JSON-RPC `tools/call`. The UUIDs below are synthetic. Use IDs and versions from your connection's results. The API-derived reference lists every optional field and bound. [Read schemas](/mcp/tools/read/) · [Write schemas](/mcp/tools/settings/)

## Read tools

Each configuration read requires the OAuth scope `settings:read`. `preview_recap_edition` (and `recap_preview_edition`) additionally requires `articles:read` because it composes matched library items, includes prior-recap deduplication only when `recaps:read` is also granted, applies MCP feed-title redaction and marks returned results as untrusted third-party data. History can contain earlier prompts and settings.

| Tool and equivalent alias | Example arguments | Result |
| --- | --- | --- |
| `list_recap_module_types` · `recap_list_module_types` | `{}` | `types` with kinds, compatible renderers, field schemas, limits and installed Custom code metadata |
| `list_recap_editions` · `recap_list_editions` | `{}` | `editions` configured for this owner |
| `get_recap_edition` · `recap_get_edition` | `{"edition_id":"sample_digest"}` | Edition by key or UUID, including schedule, delivery and version |
| `list_recap_modules` · `recap_list_modules` | `{"edition_id":"sample_digest"}` | `modules` in position order |
| `get_recap_module` · `recap_get_module` | `{"module_id":"<id-21>"}` | Module fields and version |
| `preview_recap_edition` · `recap_preview_edition` | `{"edition_id":"sample_digest","window":{"start":"2026-01-01T00:00:00Z","end":"2026-01-02T00:00:00Z"}}` | Composed system prompt, bounded user message, prompt diff, match counts, sample titles, widget configurations, rendered blocks and status notes |
| `list_recap_revisions` · `recap_list_revisions` | `{"edition_id":"<id-10>"}` | `revisions` and `next_cursor`. Optional edition and module filters take UUIDs. Return the cursor on the next call until it is null. |

To compare an edit, supply both `edition_id` and a complete `draft` to preview. To try an unsaved edition, omit the ID. For example, `{"draft":{"edition":{"key":"sample_digest","label":"Sample digest"},"modules":[]}}` previews a new edition against the default module-composed prompt. Preview makes no model call and saves no edition, revision or digest. Normal MCP usage accounting still applies.

## Write tools

Each call requires the `settings` edit category. Writes that change AI behavior, prompts, models, schedules, delivery or revision state additionally require `ai_actions`: `set_recap_module_prompt` and `rollback_recap_revision` (and their `recap_` aliases) always require both `settings` and `ai_actions` for discovery and execution; `create_recap_edition` and `update_recap_edition` stay listed under `settings` and require `ai_actions` whenever `audio`, `model`, `schedule`, `enabled`, `email_enabled` or `period_mode` is included; and `create_recap_module` and `update_recap_module` stay listed under `settings` and require `ai_actions` whenever `prompt_snippet` or `custom_ref.declarative.prompt_snippet` (including `null`) is included. Reordering, module enable/disable, input bindings, image selectors, deletes and label/key/deduplicate-only edition edits stay on `settings` alone. The authenticated OAuth client supplies the revision actor. Creation and versioned updates take editable fields directly in the arguments object. For an update, send only the changed fields plus the ID and `expected_version`. Narrow setters replace one field or binding in the current module.

| Tool and equivalent alias | Example arguments | Result |
| --- | --- | --- |
| `create_recap_edition` · `recap_create_edition` | `{"key":"sample_digest","label":"Sample digest","enabled":false}` | Created edition. Optional fields include schedule, `email_enabled`, `deduplicate`, `period_mode` and model. |
| `update_recap_edition` · `recap_update_edition` | `{"edition_id":"sample_digest","expected_version":1,"schedule":{"hour":8,"days":[1,3,5]}}` | Updated edition and version |
| `delete_recap_edition` · `recap_delete_edition` | `{"edition_id":"sample_digest"}` | Revision containing the removed edition and modules |
| `create_recap_module` · `recap_create_module` | `{"edition_id":"sample_digest","key":"sample_notes","title":"Notes","kind":"prose","renderer":"list"}` | Created module with ID and version |
| `update_recap_module` · `recap_update_module` | `{"module_id":"<id-22>","expected_version":1,"widget_config":{"tickers":[{"symbol":"SAMP","label":"Sample"}],"timeframe":"1w"}}` | Updated module and version. This example edits an existing markets module. |
| `reorder_recap_modules` · `recap_reorder_modules` | `{"edition_id":"sample_digest","ordered_ids":["<id-22>","<id-21>"]}` | `modules` in saved order. Include every module exactly once. |
| `set_recap_module_enabled` · `recap_set_module_enabled` | `{"module_id":"<id-21>","enabled":false}` | Updated module, retaining its configuration |
| `delete_recap_module` · `recap_delete_module` | `{"module_id":"<id-21>"}` | Revision containing the removed module |
| `bind_recap_module_inputs` · `recap_bind_module_inputs` | `{"module_id":"<id-21>","inputs":{"sources":{"feed_types":["notes"]},"claim":"shared"}}` | Updated module and full replacement binding |
| `set_recap_module_prompt` · `recap_set_module_prompt` | `{"module_id":"<id-21>","prompt_snippet":"List the open questions."}` | Updated module. Pass null to clear the snippet. |
| `set_recap_module_image_selector` · `recap_set_module_image_selector` | `{"module_id":"<id-23>","image_selector":{"from":["content_images"],"mode":"gallery","dedupe":"url","max_per_item":4,"max_total":12}}` | Updated images module. Mode must agree with its renderer. |
| `rollback_recap_revision` · `recap_rollback_revision` | `{"revision_id":"<id-31>"}` | New revision recording restoration of the chosen before state |

Disable the final edition to pause all scheduled recaps. `delete_recap_edition` and `delete_recap_module` declare `destructiveHint` so MCP clients can surface a warning, while returning a deletion revision that `rollback_recap_revision` can restore.

## Podcast audio

Read `get_recap_edition` and keep both entries in `audio.formats`. Each carries `kind`, `enabled`, `prompt`, `hosts` (name, role, voice), `section_order` and integer `coverage_target` (1–100). Read-aloud uses one narrator, full coverage and an optional delivery style. Discussion starts disabled and unconfigured; enabling it requires 2 to 6 distinct named hosts with roles and voice IDs plus a nonempty script prompt. Set `audio.pronunciations` to an array of `{"token","spoken","category"}` objects (`category` is `currency`, `unit`, `term` or `handle`; handles start with `@`). Send the complete edited `audio` object with `edition_id` and `expected_version` to `update_recap_edition`. Creating or editing audio settings requires both `settings` and `ai_actions`.

Call `get_recap_dictionary` (alias `recap_get_dictionary`) with `{}` and `settings:read`. It returns the merged global database defaults and your account overrides. Keep the returned entries you want to retain and append or edit items such as `{"token":"Lab7","spoken":"Lab seven","category":"term"}`. Call `update_recap_dictionary` (alias `recap_update_dictionary`) with the full `entries` array and `expected_version`. This replacement requires both write grants. The dictionary allows up to 256 unique tokens. Edition overrides take precedence. Use `list_recap_revisions` without an edition filter to find owner-wide dictionary edits and `rollback_recap_revision` to undo one.

With AI actions, call `generate_recap_audio` with `{"recap_id":"<recap-id>","kind":"discussion"}` or `"kind":"read_aloud"`. The previous ID-only call is rejected. Synchronous completion returns `kind`, `ready` and `already_existed`; reasoning-model discussions queue to the background recap worker and return HTTP 202 with `ready: false`, `in_progress: true` and `queued: true`. With `recaps:read`, inspect `list_recaps` and its `recordings` entries for `ready`, `in_progress` and `failure` before retrying. A failed or inconclusive verification identifies the turn and prevents publication.

## Error responses

A tool failure sets `result.isError` to true. For a recap service error, the text and `structuredContent.error` carry the same message as HTTP, and `structuredContent.code` identifies the error. For example, a stale version returns `{"code":"conflict","error":"Recap settings have changed"}`.

| Code | HTTP equivalent | How to respond |
| --- | --- | --- |
| `validation` | 400 | Check arguments, compatible renderers, owned input feeds, draft fields and binding limits. |
| `not_found` | 404 | List this owner's resources and select an existing ID. |
| `conflict` | 409 | Read the latest version and review the change, or choose a unique key when creating. |
| `limit` | 422 | Reduce the edition, module or draft count. |

A direct call without its grant returns a permission error. An oversized JSON-RPC request is rejected at the MCP transport's 256 KiB limit. [Recap customization](/personalization/recap-customization/) · [MCP permissions](/mcp/scopes/)
