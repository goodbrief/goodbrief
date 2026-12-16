---
title: "How does an episode reach a private podcast player?"
description: "A completed video or podcast summary can become an Episode Brief. Request narration of that saved brief, then subscribe to the private audio feed in a player."
answer: "A completed video or podcast summary can become an Episode Brief. Request narration of that saved brief, then subscribe to the private audio feed in a player."
---

Sync the source → summarize native video or transcribe and summarize show audio → publish the corresponding Episode Brief → narrate it → play the saved recording through private RSS. A news edition may separately cite the ready summary.

## When it runs

A new video/show episode triggers the configured analysis path. A listener explicitly requests narration of a saved edition.

## What you can change

Per-source automatic processing, media-specific models/prompts, language, episode mail and speech voice. Each step has its own trigger.

## From an MCP client

`sync_feed` and `process_podcast_episode` for shows, or `sync_feed` with automatic video processing and `generate_episode_recap` for summarized video. Find the saved result with `list_recaps` and call `generate_recap_audio` with `recap_id` and `"kind":"read_aloud"`. Subscribe in a player. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Follow one test show and hear its brief without narrating every item in the feed.

**Source files** `api/src/feeds/adapters/youtube.ts`, `api/src/lib/podcastProcessing.ts`, `api/src/routes/digests.ts`.
