---
title: "Process a YouTube channel or video"
description: "Store metadata, analyze accessible native video on a compatible personal model route, save the summary and mark it ready."
---

Store metadata, analyze accessible native video on a compatible personal model route, save the summary and mark it ready. Completed summaries can enter an Episode Brief or later news recap.

## When it runs

A channel, playlist or show URL supplies videos on sync. A per-source switch processes the newest eligible video. A reader can request an individual video.

## What you can change

Channel, automatic summaries, video summary prompt/model, language and inclusion of explicitly labeled metadata-only announcements.

## From an MCP client

`add_feed`, `update_feed`, `sync_feed`, `fetch`. The individual native-video summary action is in the reader. `generate_episode_recap` consumes an existing summary. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Analyze the newest test video, then locate its summary and readiness time.

**Source files** `api/src/lib/youtubeSource.ts`, `api/src/feeds/adapters/youtube.ts`, `api/src/routes/stories.ts`.
