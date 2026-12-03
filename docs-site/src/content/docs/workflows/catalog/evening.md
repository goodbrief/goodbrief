---
title: "Evening Recap"
description: "Select the daytime window, apply editorial policy and save a cited edition."
---

Select the daytime window, apply editorial policy and save a cited edition. Optional novelty supplies published prose from up to two recent non-test daily editions within 72 hours. Inspect updates alongside their sources.

## When it runs

Daily scheduled slot, default 17:00 Zurich, or named test/catch-up.

## What you can change

Own schedule, prompt, model, language, novelty switch (default off), source rules, extras and mail.

## From an MCP client

`get_user_settings`, `update_user_settings`, `generate_recap`, `list_recaps`, `fetch`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Compare the morning announcement with an evening correction.

**Source files** `api/src/routes/digests.ts`, `api/src/lib/recapDeduplication.ts`, `src/components/AISettings.tsx`.
