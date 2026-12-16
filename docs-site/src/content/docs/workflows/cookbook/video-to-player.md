---
title: "Listen to a video briefing"
description: "After a compatible native video summary completes, call generate_episode_recap."
---

**Before you start.** AI actions, recap read and a capable personal speech route.

After a compatible native video summary completes, call `generate_episode_recap`. Find the saved edition with `list_recaps`, then call `generate_recap_audio` with `recap_id` and `"kind":"read_aloud"` and open it in the private feed.

**Check the result.** Match the Episode Brief’s title with its saved recording and the entry in the private podcast feed.

[Take an episode from discovery to a podcast player](/workflows/catalog/media-to-player/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/routes/digests.ts`.
