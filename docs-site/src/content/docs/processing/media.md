---
title: "How do podcasts and videos become briefing evidence?"
description: "Understand transcription, native video analysis, reusable summaries and Episode Briefs."
answer: "Podcast processing saves a transcript before summarization. Video processing uses a compatible native video model. A completed summary has its own readiness time and can qualify for later delivery."
---

For a podcast, intake finds a playable enclosure. Transcription retains text and available speaker or timing evidence; model-identified speaker labels are cleaned and capped at 80 characters (falling back to `Speaker N`), and long-transcript summarization is bounded to 20 chunks with a clear error if exceeded. If a later summary fails, check for a saved transcript before paying for transcription again. Shows can override their summary instructions.

For a video, choose a route that supports native video analysis. A discovered video alone does not provide a completed analysis. Once a summary is ready, it can enter a news edition or a dedicated Episode Brief under the source’s processing and delivery settings.

[Recover a podcast summary](/workflows/cookbook/episode-recovery/) · [Episode to player](/workflows/catalog/media-to-player/)

**Source files** `api/src/lib/podcastProcessing.ts`, `api/src/feeds/adapters/youtube.ts`, `api/src/lib/recapCandidates.ts`.
