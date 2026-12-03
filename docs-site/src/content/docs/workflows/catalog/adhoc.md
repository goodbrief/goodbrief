---
title: "Generate a one-off custom recap"
description: "Select an ad hoc period, gather eligible sources, filter and generate one saved cited recap."
---

Select an ad hoc period, gather eligible sources, filter and generate one saved cited recap. Explicit types override type defaults while feed exclusions and readiness rules still apply.

## When it runs

Manual composer or MCP request with a topic.

## What you can change

Topic, optional lookback of 1–720 hours (default 168) and selection from 12 source types in UI/HTTP. Saved model/language apply.

## From an MCP client

`generate_recap` supports digestType and customPrompt. Per-run lookbackHours and sourceTypes require the custom composer or HTTP. Use `list_recaps` or `fetch` for results. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Request only publication issues from the last week and inspect the saved options.

**Source files** `api/src/lib/customRecapOptions.ts`, `src/components/CustomRecapDialog.tsx`, `api/src/routes/digests.ts`.
