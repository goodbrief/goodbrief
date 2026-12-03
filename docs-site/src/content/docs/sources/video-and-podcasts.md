---
title: "Should I enable automatic episode processing?"
description: "Check discovery and playback before enabling analysis for a channel, playlist or show."
---

For video, preview the channel or playlist and inspect a discovered item. Confirm the chosen personal model supports native video analysis before enabling automatic processing. An announcement can exist before there is source material for an Episode Brief.

For podcasts, follow a show with playable feed enclosures. Inspect a saved episode’s title and enclosure before transcribing. Transcription and summarization have separate outcomes. If the summary fails, check whether the transcript is already available before requesting recovery.

Choose per-source processing and Episode Brief delivery independently. A completed summary can also enter a later news edition. [Media processing](/processing/media/) · [Trace an episode to a player](/workflows/catalog/media-to-player/)

**Implementation** `api/src/feeds/adapters/youtube.ts`, `api/src/feeds/adapters/podcast.ts`, `api/src/lib/podcastProcessing.ts`.
