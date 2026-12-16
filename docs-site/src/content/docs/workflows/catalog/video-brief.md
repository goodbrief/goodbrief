---
title: "Publish a YouTube Episode Brief"
description: "Wrap the existing summary and its source reference into a video Episode Brief."
---

Wrap the existing summary and its source reference into a video Episode Brief. Skip an existing edition or disabled delivery. Read it in What’s New or receive optional email.

## When it runs

Event after a successful video summary, or manual MCP using an already summarized YouTube episode.

## What you can change

Video Episode Brief switch, upstream prompt/model/language and email. Request audio separately.

## From an MCP client

Use `generate_episode_recap` to publish the recap, then `list_recaps` and `fetch` to read it. To narrate it, call `generate_recap_audio` with `recap_id` and `"kind":"read_aloud"`. The publication tool maps to the YouTube recap route. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Publish a summarized test video twice and inspect the single brief.

**Source files** `api/src/routes/digests.ts`, `api/src/feeds/adapters/youtube.ts`, `api/src/lib/mcpControlTools.ts`.
