---
title: "Take one edition into a podcast player"
description: "Choose a saved recap and configure speech and transcription providers in Settings."
---

**Before you start.** Recap read and AI actions.

1. Choose a saved recap and configure speech and transcription providers in Settings.

2. Read `list_recaps` and select the intended edition. Use `generate_recap_audio` with `recap_id` and `kind` (`read_aloud` or `discussion`). Check `recordings` in `list_recaps` before resubmitting after an interruption.

3. Open the private feed in a podcast player. Compare the episode title and date with the saved briefing. Keep the subscription URL private.

[Narrate a recap and listen through a private podcast feed](/workflows/catalog/narration/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/routes/digests.ts`, `api/src/routes/podcast.ts`.
