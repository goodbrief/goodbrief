---
title: "Publish a podcast Episode Brief"
description: "When enabled, upsert a podcast Episode Brief with a reference to the source."
---

When enabled, upsert a podcast Episode Brief with a reference to the source. An updated summary refreshes the edition. Email is optional on first creation. Ready summaries can also contribute to news editions.

## When it runs

Event at the end of successful podcast processing. Input is the completed summary for that episode.

## What you can change

Episode switch and email, per-show summary instructions, account language, model and later narration.

## From an MCP client

`process_podcast_episode` drives the podcast-specific path. Use `list_recaps` and `fetch` to retrieve the saved result. To narrate it, call `generate_recap_audio` with `recap_id` and `"kind":"read_aloud"`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Regenerate the summary of a test show and inspect the existing edition.

**Source files** `api/src/lib/podcastProcessing.ts`, `api/src/routes/podcast.ts`, `src/components/PodcastManager.tsx`.
