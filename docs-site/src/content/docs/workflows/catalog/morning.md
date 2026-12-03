---
title: "Morning Briefing"
description: "Gather eligible arrivals and newly ready material in the morning window, filter and size the actual model input, then publish cited prose to What’s New and optionally email."
---

Gather eligible arrivals and newly ready material in the morning window, filter and size the actual model input, then publish cited prose to What’s New and optionally email.

## When it runs

Daily scheduled slot, default 07:00 Zurich. Can also be tested or caught up by an authorized reader or agent.

## What you can change

Hour, weekdays, paired/independent period, prompt, language, model, source policy, novelty, extras and email.

## From an MCP client

`get_user_settings`, `update_user_settings`, `generate_recap`, `get_recap_status`, `list_recaps`, `fetch`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Open an overnight item from the first citation and check the saved period.

**Source files** `api/src/routes/digests.ts`, `api/src/lib/recapCandidates.ts`, `src/components/AISettings.tsx`.
