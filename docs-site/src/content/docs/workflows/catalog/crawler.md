---
title: "Monitor changes to a webpage"
description: "Fetch with the selected provider, retain a baseline, compare the next snapshot and publish a change article when warranted."
---

Fetch with the selected provider, retain a baseline, compare the next snapshot and publish a change article when warranted. Structured captures also retain data and its schema.

## When it runs

Due source schedule, Run now or MCP. Input is a URL plus extraction instructions or a schema.

## What you can change

Retrieval provider, extraction prompt, proposed or edited JSON schema, comparison prompt/model and calendar rule.

## From an MCP client

`add_feed`, `update_feed`, `sync_feed`, `list_library_records`. The model-assisted schema proposal has a UI/HTTP action. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Track a release-status table and compare a changed row with the baseline.

**Source files** `api/src/feeds/adapters/crawler.ts`, `api/src/routes/stories.ts`, `src/components/AddCrawlerDialog.tsx`.
