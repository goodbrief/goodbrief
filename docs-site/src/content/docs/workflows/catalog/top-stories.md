---
title: "Group recent coverage into Top Stories"
description: "Group related reports, label and rank clusters, and open their constituent articles."
---

Group related reports, label and rank clusters, and open their constituent articles. The next computation replaces the current grouping. The pool covers at most 150 eligible articles in 24 hours.

## When it runs

Opt-in hourly feed pass or manual clustering. Inputs are recent visible articles.

## What you can change

Enablement, participating sources through visibility, clustering prompt and model. Very small pools skip the model call.

## From an MCP client

`update_user_settings` to enable, `list_library_records` for cluster records and `fetch`. Direct recomputation uses the app/HTTP route. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Open independent reports of the same test announcement from one group.

**Source files** `api/src/lib/storyClusters.ts`, `api/src/feeds/dispatcher.ts`, `api/src/routes/articles.ts`.
