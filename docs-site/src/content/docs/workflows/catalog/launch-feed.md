---
title: "Follow a launch listing preset"
description: "Resolve the supported public launch listing into individual release articles."
---

Resolve the supported public launch listing into individual release articles. Detail hydration can retain canonical launch-video links. The existing RSS adapter handles these records.

## When it runs

Select the launch preset in Add Feed, then sync manually or on schedule.

## What you can change

Source settings, visible grouping, full-text retrieval and recap participation.

## From an MCP client

`add_feed`, `update_feed`, `sync_feed`, `list_articles`. The preset picker is in Add Feed. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Open a launch article and follow its demo link.

**Source files** `src/components/AddFeedDialog.tsx`, `api/src/lib/ycLaunches.ts`, `api/src/feeds/adapters/rss.ts`.
