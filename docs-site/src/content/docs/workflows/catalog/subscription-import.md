---
title: "Import subscriptions from OPML"
description: "Parse feeds and categories, review the parsed list and import."
---

Parse feeds and categories, review the parsed list and import. Inspect the new sources and their first sync.

## When it runs

Manual import of an OPML file.

## What you can change

Subscriptions and categories in the input file, then individual settings on imported feeds.

## From an MCP client

UI file import. An agent can use `add_feed` for each chosen subscription and `list_feeds` to verify. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Move two test subscriptions and verify their categories.

**Source files** `src/components/FeedImporter.tsx`, `api/src/routes/feeds.ts`.
