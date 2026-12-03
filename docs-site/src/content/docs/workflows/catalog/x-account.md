---
title: "Follow an X account timeline"
description: "Read timeline entries with a saved cursor, expand media and repost context, deduplicate conversations and save posts."
---

Read timeline entries with a saved cursor, expand media and repost context, deduplicate conversations and save posts. Replies are excluded, including self-reply continuations.

## When it runs

Scheduled, manual or MCP sync with the owner's X credential.

## What you can change

Cadence, source visibility, recap focus and participation. Inspect aggregate retrieval activity.

## From an MCP client

`add_feed`, `update_feed`, `sync_feed`, `get_x_usage`, `list_articles`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Follow one test timeline and compare its first saved post with its upstream thread.

**Source files** `api/src/feeds/adapters/x.ts`, `api/src/lib/xPolicy.ts`, `api/src/lib/xUsage.ts`.
