---
title: "Refresh a chart from a structured dataset"
description: "Read the dated Epoch AI CSV, aggregate reported operational facility IT power across the configured dimensions and save dated, sourced values."
---

Read the dated Epoch AI CSV, aggregate reported operational facility IT power across the configured dimensions and save dated, sourced values. Inspect coverage and unchanged/missing outcomes separately from narrative research.

## When it runs

Manual dataset check or eligible story schedule with the built-in dated CSV source selected.

## What you can change

Supported location dimensions, GW units, schedule and charts-only mode. Values represent listed facilities. A zero means that the dataset lists no qualifying capacity for that location and date. The built-in connector defines the available measure and coverage.

## From an MCP client

`update_story`, `run_story` with dataset_key, `list_story_metrics`. The structured read itself uses no model tokens. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Compare two covered regions and read the scope note before interpreting a zero.

**Source files** `api/src/lib/epochMetric.ts`, `api/src/lib/epochMetricSync.ts`, `api/src/lib/storyMetrics.ts`.
