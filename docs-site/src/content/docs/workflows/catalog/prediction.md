---
title: "Track a prediction event"
description: "Resolve the event, record probability snapshots and compare submarkets."
---

Resolve the event, record probability snapshots and compare submarkets. Initial discovery, resolution or an absolute move of at least five percentage points can produce an article. Quiet checks still supply chart history.

## When it runs

Due tracker schedule, manual check or MCP with an event URL.

## What you can change

Event, polling calendar and recap placement. The change threshold is implemented in the adapter.

## From an MCP client

`add_feed`, `update_feed`, `sync_feed`, `list_articles`, `list_library_records`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Compare two snapshots with a three-point move and check whether an article appeared.

**Source files** `api/src/feeds/adapters/polymarket.ts`, `api/src/lib/polymarket.ts`, `src/components/PolymarketDataView.tsx`.
