---
title: "Research a chart with cited observations"
description: "Define a measure, search for dated evidence, validate period/unit/dimension and record observations or a gap."
---

Define a measure, search for dated evidence, validate period/unit/dimension and record observations or a gap. Display a series with provenance. Report-only, charts-only and combined runs allow different outputs.

## When it runs

Data-story setup, due automatic check or manual charts-only run. Input is a metric definition and evidence policy.

## What you can change

Up to eight datasets, dimensions, units, geography, observation frequency, final/preliminary policy, preferred sources, model and independent check schedule.

## From an MCP client

`create_story`, `update_story`, `run_story`, `list_story_metrics`, `list_story_runs`. A dataset_key targets one chart without publishing a narrative. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Track a quarterly index and leave the missing quarter visible.

**Source files** `api/src/lib/storyMetrics.ts`, `api/src/lib/metricDatasets.ts`, `api/src/lib/metricProgress.ts`.
