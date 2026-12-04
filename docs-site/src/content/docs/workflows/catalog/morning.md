---
title: "Morning Briefing"
description: "Gather eligible arrivals and newly ready material in the morning window, filter and size the actual model input, then publish cited prose to What’s New and optionally email."
---

Gather eligible arrivals and newly ready material in the morning window, filter and size the actual model input, then publish cited prose to What’s New and optionally email.

## When it runs

The daily slot defaults to 07:00 in the reader’s effective schedule zone. An authorized reader or agent can also test or catch up an edition. [Time zone precedence](/self-host/scheduling-time-zone/#per-user-time-zone)

## What you can change

Hour, weekdays, paired/independent period, prompt, language, model, source policy, novelty, extras and email.

## From an MCP client

`get_user_settings`, `update_user_settings`, `generate_recap`, `get_recap_status`, `list_recaps`, `fetch`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Open an overnight item from the first citation and check the saved period.

**Source files** `api/src/routes/digests.ts`, `api/src/lib/recapCandidates.ts`, `src/components/AISettings.tsx`.
