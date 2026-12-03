---
title: "Can an agent run a native briefing?"
description: "A client with source and settings access can configure a briefing and request a test after browser consent and provider setup. GoodBrief runs the saved schedule after the client disconnects."
answer: "A client with source and settings access can configure a briefing and request a test after browser consent and provider setup. GoodBrief runs the saved schedule after the client disconnects."
---

Discover granted tools, inspect saved settings, add a source, save or edit the workflow and request a test. Read back the saved result and due/health state. A client can disconnect after saving a native schedule.

## When it runs

An authorized agent configures a source or native schedule; GoodBrief executes subsequent due work.

## What you can change

Separate read and write grants, allowed models, personal budget, sources, weekdays and prompts. Settings groups have different merge behavior.

## From an MCP client

`list_feeds`, `add_feed`, `sync_feed`, `get_user_settings`, `update_user_settings`, `generate_recap`, `get_recap_status`, `list_recaps`, `fetch`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Set up a Friday release edition from a client, then verify the due slot.

**Source files** `api/src/lib/mcpTools.ts`, `api/src/lib/mcpControlSchema.ts`, `api/src/lib/mcpControlTools.ts`.
