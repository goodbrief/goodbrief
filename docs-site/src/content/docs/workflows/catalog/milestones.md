---
title: "Monitor one-time milestones and an end date"
description: "Verify a new milestone against evidence, publish under the saved policy and remember the milestone."
---

Verify a new milestone against evidence, publish under the saved policy and remember the milestone. Expiry ends further scheduled research. Run history records what happened.

## When it runs

Scheduled or manual story check against a saved milestone list.

## What you can change

Milestones, end time, sources, evidence criteria, calendar, publication settings and model.

## From an MCP client

`update_story`, `run_story`, `list_story_runs`, `fetch`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Track preview and general availability as distinct events and inspect a repeat check.

**Source files** `api/src/lib/storyPolicy.ts`, `api/src/lib/storyResearch.ts`, `src/components/stories/StoryMonitoring.tsx`.
