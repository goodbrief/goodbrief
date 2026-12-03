---
title: "Import, correct and audit a manual chart"
description: "Validate and store a value with observation date and provenance."
---

Validate and store a value with observation date and provenance. Identical points can be replayed. Correct with an expected revision and inspect the retained prior value. Manual-only datasets skip automatic research.

## When it runs

Manual entry, UI correction or MCP import of sourced points.

## What you can change

Dataset, unit, dimensions, status, period, evidence and notes. Import up to 100 points with per-point outcomes.

## From an MCP client

`add_story_metric`, `import_story_metrics`, `list_story_metrics`. Read configuration or retained history with the scoped library tools. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Import three sourced values, then correct the preliminary one.

**Source files** `api/src/lib/metricObservations.ts`, `api/src/lib/metricSchedule.ts`, `api/src/lib/mcpWriteTools.ts`.
