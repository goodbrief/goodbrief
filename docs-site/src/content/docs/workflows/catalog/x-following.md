---
title: "Import followed accounts"
description: "Load the authorized following list, select accounts and create account sources."
---

Load the authorized following list, select accounts and create account sources. Their timelines then follow the normal polling policy.

## When it runs

Manual browser authorization and account selection.

## What you can change

Selected accounts, individual cadence and recap eligibility.

## From an MCP client

UI authorization and bulk selection. `add_feed` creates an individual X source. `list_feeds` verifies the result. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Select two synthetic test accounts and inspect the two sources.

**Source files** `src/components/XImportFollowing.tsx`, `api/src/routes/auth.ts`.
