---
title: "Discover and transcribe a podcast"
description: "Resolve a show or paste RSS, parse playable enclosures, transcribe, persist timing and speaker evidence, then summarize."
---

Resolve a show or paste RSS, parse playable enclosures, transcribe, persist timing and speaker evidence, then summarize. Saved text survives a later summary failure. Long transcripts can be summarized from chronological chunk notes.

## When it runs

Show RSS sync discovers episodes. Separate hourly processing takes the newest eligible episode from up to two enabled shows. Manual/MCP processing can select an owned episode.

## What you can change

Show auto-transcription, speech provider/model, speaker hints, per-show or account summary prompt, summary model, language and deliberate retranscription.

## From an MCP client

`add_feed`, `update_feed`, `sync_feed`, `process_podcast_episode`, `fetch`. Inspect the transcript with transcript access. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Regenerate a test episode summary from the saved transcript and inspect the reused evidence.

**Source files** `api/src/feeds/adapters/podcast.ts`, `api/src/lib/podcastEpisodes.ts`, `api/src/lib/podcastProcessing.ts`.
