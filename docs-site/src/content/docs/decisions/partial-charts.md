---
title: "Keep independent outcomes for chart series"
description: "A story can have a sourced narrative and several time series."
---

A story can have a sourced narrative and several time series. The source for one series may report late or publish a preliminary figure.

## Decision

Record chart progress separately and retain completed observations. A chart-only check can update a selected series independently of a narrative refresh.

## Consequences

A single run can yield mixed outcomes. Check each series’ date, unit and source before treating the chart as complete.

[Related guide](/processing/followed-stories/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/metricProgress.ts`. Behavior reviewed 3 December 2026.
