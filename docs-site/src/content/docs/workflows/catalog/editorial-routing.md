---
title: "Select and place sources for a briefing"
description: "Use arrival or readiness, source-type and feed gates, focus/high-signal and topical selection."
---

Use arrival or readiness, source-type and feed gates, focus/high-signal and topical selection. Favor high priority before caps. Measure the selected sources and condense when needed. Keep references and coverage details with the edition.

## When it runs

During scheduled or custom generation, using source and account preferences.

## What you can change

Source types, selected X feeds, metadata-only media, per-feed include/focus, high-signal prompt/model, priority and topical or research placement. Reader visibility is independent.

## From an MCP client

`update_feed`, `get_user_settings`, `update_user_settings`, `generate_recap`, `fetch`. Inspect input details in the reader. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Hide a research channel in All Articles and put its eligible findings in the research section.

**Source files** `api/src/lib/recapCandidates.ts`, `api/src/lib/feedRecapPolicy.ts`, `api/src/lib/recapInputBudget.ts`.
