---
title: "Schedule a weekly or custom recurring briefing"
description: "Schedule a recurring topical edition with a question, weekday, coverage window and optional mail delivery."
---

Save a label, question and calendar. On the due slot select from the preceding scheduled cutoff, optionally filter by topic, generate with citations and save. Mail is per edition.

## When it runs

Enabled saved definition. Choose one weekday for weekly, several for several issues a week, or every day.

## What you can change

Name, description, prompt, model routing, language, hour/days, email and account/source inclusion rules. A weekly cadence comes from the chosen weekday.

## From an MCP client

`get_user_settings`, `update_user_settings`, `generate_recap`, `get_recap_status`, `list_recaps`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Schedule a Friday digest asking which test releases changed compatibility.

**Source files** `src/components/AISettings.tsx`, `src/lib/preferencesApi.ts`, `api/src/routes/digests.ts`.
