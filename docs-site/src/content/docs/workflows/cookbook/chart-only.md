---
title: "Refresh one series without rewriting the report"
description: "Choose a dataset_key from the story, call run_story for that chart, follow list_story_runs, then inspect the dated values."
---

**Before you start.** Stories + AI actions and story read.

Choose a dataset_key from the story, call `run_story` for that chart, follow `list_story_runs`, then inspect the dated values. An unavailable source may leave a gap.

**Check the result.** Inspect the selected series’ latest period and its source. A gap remains a missing observation.

[Research a chart with cited observations](/workflows/catalog/grounded-charts/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/metricProgress.ts`.
