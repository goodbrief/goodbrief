---
title: "Finish an episode whose summary failed"
description: "Open Source Health for the affected show and identify which processing step failed."
---

**Before you start.** AI actions for processing, article and transcript read for text.

1. Open Source Health for the affected show and identify which processing step failed.

2. Check whether the episode already has a completed transcript. If it does, request summary processing using `process_podcast_episode` on that episode.

3. Read back the saved transcript and summary. Reusing the transcript avoids a second transcription charge. Summary generation can still incur its own charge.

[Discover and transcribe a podcast](/workflows/catalog/podcast/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/podcastProcessing.ts`, `api/src/lib/mcpReadTools.ts`.
