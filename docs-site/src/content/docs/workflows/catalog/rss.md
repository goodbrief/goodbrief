---
title: "Follow an RSS or Atom feed"
description: "Preview a sample, follow, parse and deduplicate entries, hydrate eligible bodies and cache images."
---

Preview a sample, follow, parse and deduplicate entries, hydrate eligible bodies and cache images. Articles appear in the reader and eligible recaps.

## When it runs

Hourly dispatcher, Sync now or MCP. Start with a feed URL or a discovered feed.

## What you can change

Category, body extraction, direct or personal retrieval provider, selectors, image policy, visibility and recap rules.

## From an MCP client

`add_feed`, `update_feed`, `sync_feed`, `list_articles`. Feed discovery and preview are in the UI. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Follow a synthetic release feed and open the original from its first item.

**Source files** `api/src/feeds/adapters/rss.ts`, `src/components/AddFeedDialog.tsx`, `api/src/lib/feedHydrationPolicy.ts`.
