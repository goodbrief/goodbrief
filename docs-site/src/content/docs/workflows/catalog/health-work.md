---
title: "Diagnose and retry source or processing failures"
description: "Record failure class and next eligibility, group work under its source and inspect the actual article/job."
---

Record failure class and next eligibility, group work under its source and inspect the actual article/job. Probe or retry eligible work using its current version, then read the outcome. Saved progress may be reusable.

## When it runs

Sync or processing result, bounded automatic retry or manual/MCP review.

## What you can change

Expected source cadence, pause/resume, decision per work item and explicit consent for paid processing. Provider failures and quiet sources have different remedies.

## From an MCP client

`get_source_health`, `apply_source_health_decisions`, `list_user_notifications`. Retrying processing requires AI permission in addition to sources. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Find a failed episode under a healthy show and retry only that episode.

**Source files** `api/src/lib/sourceHealth.ts`, `api/src/lib/mcpHealthTools.ts`, `api/src/lib/sourceHealthActions.ts`.
