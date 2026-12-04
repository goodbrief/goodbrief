---
title: "Monitor an X News query"
description: "Fetch news summaries, save or update stories, optionally load underlying posts."
---

Fetch news summaries, save or update stories, optionally load underlying posts. Complete scans cover seven days. Recent scans overlap, widen after downtime and periodically rescan the full window.

## When it runs

Manual or scheduled X News search. New sources default to 05:00 and 16:00 in the installation schedule zone. Legacy sources without a cadence run hourly.

## What you can change

Query, 1–100 results, 0–10 underlying posts per story, complete/recent, hourly/twice daily/daily/manual and polling hours. Usage counts attempts and returned objects, including repeat reads.

## From an MCP client

`add_feed`, `update_feed`, `sync_feed`, `get_x_usage`. Inspect saved articles with `fetch`. On-demand underlying-post retrieval is a reader action. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Compare a query with zero underlying posts against a capped retrieval.

**Source files** `api/src/feeds/adapters/x.ts`, `api/src/lib/xPolicy.ts`, `api/src/lib/xStoryPosts.ts`.
