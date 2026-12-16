---
title: "Customize a recap edition"
description: "Choose the sections, sources, images and widgets in a recap, preview the composed prompt and undo an edit."
---

An edition holds the schedule, delivery choice and ordered sections for one recurring recap. A module is the saved configuration for a section. In the Settings layout, **Recaps → Editions** owns the edition and **Recaps → Sections** owns its modules. Each edition has a unique key. A module key is unique within its edition.

New profiles start with daily morning and evening editions at 07:00 and 17:00 in their schedule time zone. Email and deduplication start off. Disable an edition to pause it. Select **Generate test recap** to try the saved settings without completing a scheduled slot. A test can send a labeled email when edition email is enabled.

A migrated section can explicitly include its selected feeds when their source type is off. This binding still respects feed participation and the requested source types of a one-off recap.

## Podcast formats

Open **Recaps → Editions → Edit edition → Podcast formats and pronunciation**. Enable each format you want to generate from saved recaps. Saving a setting never orders a recording. Use **Version history** to undo an edition edit. Disabling a format leaves saved audio available.

- **Read-aloud** reads the complete recap. Leave the voice blank to use the saved speech preference. A delivery style requires a compatible Gemini 3.8 speech model.
- **Discussion** starts disabled and unconfigured for every edition. To enable it, supply a discussion prompt and 2 to 6 hosts with distinct names, roles and voice IDs supported by your speech provider, then choose a coverage target (1–100%). Each script request states the recap's section and item counts, the required turn minimum (at least the host count and the required number of sections) up to the 40-turn speech limit, and the 4,000-character per-turn limit; when items outnumber turns, the model is instructed to cover multiple items per turn rather than drop coverage. Configurations whose coverage target requires more than 40 sections are rejected before any model call. Script and factual-review calls use the provider's model output limit with no fixed token cap and share one deadline. In the 70-minute background run, scripting can use up to 35 minutes, leaving at least 10 minutes for factual review and 25 minutes for speech synthesis and transcript verification. An early script finish gives the review more time. In-request discussions reserve 10 minutes each for review and speech. The script check requires every host to speak, estimates item coverage from shared terms and checks figures against the cited section. The edition model gets one chance to correct a rejected script. If figures cannot be extracted from a cited section, generation stops without a correction call. A separate model review checks claims and attribution once a script passes. Discussions whose script model uses the long reasoning budget run in the background recap worker (70-minute work budget, 75-minute lease and reader watch window) instead of inside the API request; read-aloud and standard-budget discussions run in-request.
- Enter heading fragments in priority order, one per line. Unmatched sections keep their relative order.
- **Recaps → Editions → Pronunciation dictionary** edits pronunciations across all editions. Each entry has a category (`currency`, `unit`, `term` or `handle`), a case-sensitive token and a spoken form in words only (handles start with `@`). The database seeds generic currency, unit and common abbreviation entries as global defaults that you can edit, override or suppress per account. Set a matching token under **Pronunciation overrides for this edition** to change it locally. Each dictionary save has its own version and rollback history.

[Generate and verify a recording](/delivery/podcast-feed/) · [Edit audio with MCP](/mcp/recap-tools/#podcast-audio)

## Choose a section

| Kind | Renderers | When to use it |
| --- | --- | --- |
| `prose` | `prose_sections`, `prose_block`, `list` | Thematic headings for the main briefing, a single headed section, or a list |
| `images` | `image_gallery`, `image_thumbnails` | A written teaser with a captioned gallery or one thumbnail per cited bullet |
| `data_widget` | `weather`, `markets` | A programmatic forecast or market snapshot |
| `custom` | The prose, list and image renderers | An escaped template, a custom prompt snippet or a reviewed registry entry |

The first enabled prose module with the `prose_sections` renderer supplies the main prompt when its binding matches or `always_include` is set. Otherwise the composer can use the edition default. Other enabled sections append their snippets in position order when they match. Set `always_include: true` for a rule or widget that belongs in every issue. A saved main prompt still receives matching section instructions and the shared citation and language rules. Placements are `header`, `body`, `after_body` and `end`. The module limit is 40 per edition, the edition limit is 30 per owner and a snippet can contain up to 20,000 characters.

## Bind inputs and choose the order

Start with the edition's candidate pool for the time window. Bind a module to owned `sources.feed_ids`, `feed_types` or the source's `topics` or `research` placement. Use `exclude_feed_ids` to omit individual feeds. Each ID list supports up to 500 entries. Global source filters and per-feed recap policies still apply. `record_types` selects articles, adapter records or stored attachments. YouTube and podcast inputs default to requiring a completed summary.

A `shared` claim lets later modules use the same item. An `exclusive` claim removes matches from later sections. For example, put an exclusive gallery before the main briefing if each photo story should appear once.

Predicates combine `all`, `any` and `not` with comparisons on allowlisted fields. For example, this binding selects research articles whose title begins with “Survey”.

```json
{"sources":{"placement":"research"},"record_types":["article"],"claim":"shared",
 "filter":{"field":"title","op":"starts_with","value":"Survey"}}
```

Use `eq`, `ne`, `in`, `contains`, `starts_with`, `ends_with`, `matches`, `gt`, `gte`, `lt`, `lte` or `exists`. The catalog lists fields such as `url.host`, `feed_type`, `record.price` and image dimensions. Match patterns support literals, character classes, anchors, dot and the repetition operators `*`, `+` and `?` within 200 characters. Validation caps a predicate at six levels and 50 nodes. Evaluation has a step budget and a failed evaluation excludes the item.

## Two photo sections

These examples are module inputs. Add the edition's ID and replace the synthetic feed ID with a feed you own when calling `create_recap_module`.

**RSS gallery.** Collect photographs from the stored article HTML, preserve captions and show up to eight images beneath one cited story. An empty gallery can indicate that the source supplied an excerpt without photographs.

```json
{
  "key": "sample_gallery", "title": "Field gallery", "kind": "images", "renderer": "image_gallery",
  "inputs": {"sources":{"feed_types":["rss"],"feed_ids":["<id-11>"]},"claim":"exclusive"},
  "prompt_snippet": "Introduce each gallery with one cited bullet.",
  "image_selector": {"from":["content_images"],"mode":"gallery","max_per_item":8,"max_total":24,"dedupe":"url","caption_template":"{{caption}}"}
}
```

**Agent-delivered photos.** Give each cited report a thumbnail from a supported supplied-photo URL in the report, with its stored article image as the second input. Set the per-item limit to one.

```json
{
  "key": "sample_photos", "title": "Photo reports", "kind": "images", "renderer": "image_thumbnails",
  "inputs": {"sources":{"feed_types":["agent_news"],"feed_ids":["<id-12>"]},"claim":"exclusive"},
  "prompt_snippet": "Write one cited bullet per photo report.",
  "image_selector": {"from":["supplied_photo_urls","article_image"],"mode":"thumbnails","max_per_item":1,"max_total":12,"dedupe":"url","caption_template":"{{title}}"}
}
```

Selectors try the `from` sources in order. They can also use `og_image`, image `attachments` when available, or a permitted adapter `record_field` such as `media.images`. An attachment record can supply material even when authenticated image delivery is unavailable. Use `host_allow` and a per-image `filter` to narrow selection. Captions accept `caption`, `alt`, `title` and `source`. Caps are 24 images per item and 48 in total. Selected remote images use the existing guarded cache path.

## Weather and market widgets

A widget has a placement and a renderer-specific `widget_config`. For weather, supply a locations array and optionally forecast days (1–7) and metrics. For markets, supply tickers with symbol and label, plus optional `timeframe` and `timeframe2`. Preview reports the configuration and placement without fetching live observations. For example, add these fields to a weather module to show a two-day forecast even when no article matches.

```json
{"kind":"data_widget","renderer":"weather","placement":"header","always_include":true,
 "widget_config":{"locations":[{"id":"sample","city":"Sample City","lat":0,"lon":0}],"forecastDays":2,"metrics":["wind"]}}
```

A markets configuration can use `{"tickers":[{"symbol":"SAMP","label":"Sample"}],"timeframe":"1w"}`. Edit an edition's copy with `update_recap_module` and its current `expected_version`. Shared sidebar location and watchlist preferences are separate from the edition's saved widget.

## Custom and Custom code

**Custom** is declarative. Set `custom_ref.declarative` to a predicate, optional selector and template or prompt snippet. For a list, use a template such as `{{#each items}}{{title}} ({{source}}) {{/each}}`. Field substitutions are escaped and output is capped at 20,000 bytes. The shared catalog publishes the supported fields and renderer combinations.

**Custom code** is installed by the operator. An edition references a registry ID and integer version. The public registry ships empty. Inspect `list_recap_module_types` for installed entries, their description, declared inputs and output, data scopes, limits, source location (`public` or `operator-overlay`) and version. Revisions record changes to an edition's reference. A registry renderer must be pure, take only its declared records, and have no network, secret or database access. Limits are at most 2,000 ms, 50,000 output bytes and 200 input items. A missing version, exception, timeout or oversized result skips that module, logs a sanitized diagnostic and adds a status note. The other sections can still be delivered.

Arbitrary user code has no execution path. A future design could run WASM inside the isolated parser worker with explicit host imports, memory caps and an execution budget. It would need a compilation and data-exchange interface. A QuickJS isolate there could accept JavaScript directly, with its own heap limit and interrupt deadline, at the cost of another runtime to maintain. Either design would need process isolation, bounded inputs and outputs, and a worker without network, database or credential access.

## Try an edit through MCP

1. Connect with `settings:read` (plus `articles:read` for preview) to inspect and the `settings` edit category to save, plus `ai_actions` when setting edition audio, schedule, delivery, enabled or model fields, editing module prompt snippets or rolling back revisions. Call `list_recap_module_types` with `{}`. Use `create_recap_edition` with `{"key":"sample_digest","label":"Sample digest","enabled":false}` to prepare an unscheduled example.
2. Call `create_recap_module` with the returned `edition_id`, `"key":"main"`, `"title":"Briefing"`, `"kind":"prose"`, `"renderer":"prose_sections"`, `"always_include":true` and `"prompt_snippet":"Group the news by theme."`. Keep its returned ID and version.
3. Call `preview_recap_edition` with the edition ID and a full `draft` containing the edition's editable fields and the ordered module inputs. Change the draft snippet to “Lead with the newest finding.” Omit stored IDs, timestamps and versions from draft objects. Inspect `system_prompt`, `user_message_preview`, `prompt_diff_vs_saved`, module match counts, sample titles and `rendered_widgets`. Preview uses the previous 24 hours by default or a start/end window up to 31 days. It performs no generation, delivery or configuration write.
4. Save the reviewed wording with `update_recap_module`, passing `module_id`, `expected_version` and `prompt_snippet`. On a conflict, fetch the module again and review the newer changes before retrying.
5. Call `list_recap_revisions` with the module ID. To undo an edit, pass that revision's ID to `rollback_recap_revision`. Rollback applies the revision's **before** state and creates a new revision. Review later edits before restoring an older state. Deleting an edition records its module collection so it can be restored with the edition.

[Tool arguments, example calls and error codes](/mcp/recap-tools/) · [Settings groups and legacy keys](/mcp/settings-mapping/)
