---
title: "Turn a monitored question into a briefing section"
description: "Scope a story to selected feeds/tags, run a check, inspect its evidence and publication decision."
---

Scope a story to selected feeds/tags, run a check, inspect its evidence and publication decision. A published story article can enter a later edition’s research section. Open the reference from that edition.

## When it runs

Native story schedule followed by an independently due news edition. Optional manual or MCP checks at either stage.

## What you can change

Question, evidence, cadence, criteria, publication, visibility, recap policy and edition settings. A quiet check remains in activity.

## From an MCP client

`create_story`, `run_story`, `list_story_runs`, `list_story_articles`, `list_recaps`, `fetch`. `generate_recap` allows a separate named test. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Look for breaking interface changes each week and cite a confirmed change in the evening briefing.

**Source files** `api/src/lib/storyPolicy.ts`, `api/src/lib/storyResearch.ts`, `api/src/lib/feedRecapPolicy.ts`.
