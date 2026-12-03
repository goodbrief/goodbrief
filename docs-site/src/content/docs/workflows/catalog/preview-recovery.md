---
title: "Test, catch up or recover a scheduled edition"
description: "Tests are marked separately and may send labeled mail."
---

Tests are marked separately and may send labeled mail. Catch-up targets the latest enabled slot, skips completed work and reuses matching paid checkpoints. Uncertain provider spend stops automatic retries.

## When it runs

Named interactive test, hourly slot check or explicit recovery. Start with the edition’s due slot and saved status.

## What you can change

Named edition and enabled schedule, email, supported model route and explicit paid retry acknowledgment. Selected long-reasoning routes run in a background job.

## From an MCP client

`get_recap_status`, `generate_recap`, `list_recaps`, `list_user_notifications`. Inspect status before requesting scheduled catch-up or retryFailed. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Run a labeled preview and verify the real slot remains due.

**Source files** `api/src/lib/recapJobs.ts`, `api/src/lib/recapRecovery.ts`, `api/src/lib/recapStatus.ts`.
