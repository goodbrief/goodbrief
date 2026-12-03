---
title: "Pair or separate the two daily windows"
description: "Paired morning starts at yesterday’s scheduled evening cutoff."
---

Paired morning starts at yesterday’s scheduled evening cutoff. Paired evening starts at today’s morning cutoff. With no enabled partner on that day, use the previous local day. Independent mode starts at the previous own scheduled cutoff. A schedule boundary can exist even if delivery failed.

## When it runs

Configuration used at generation of a morning or evening edition. Inputs are both enabled schedules and the local calendar.

## What you can change

Per-edition periodMode, hour, weekdays and enabled state. Local clock changes can produce 23- or 25-hour days.

## From an MCP client

`get_user_settings`, `update_user_settings`, `get_recap_status`, `list_recaps`, `fetch`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Disable Sunday evening and inspect the start of Monday morning’s coverage.

**Source files** `api/src/routes/digests.ts`, `api/src/lib/recapCalendar.ts`, `src/components/AISettings.tsx`.
