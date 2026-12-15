---
title: "How does a source become a cited output?"
description: "Trace intake, readiness, selection, publication and delivery through a podcast example."
answer: "GoodBrief saves an owned article when a source delivers an item, then records derived evidence such as a transcript. A later workflow selects eligible evidence and saves a cited output with its own delivery state."
---

| Stage | Example with a podcast |
| --- | --- |
| Intake | A show sync finds a playable enclosure and saves the episode. |
| Processing | Transcription saves text. Summarization can resume from that text after a failure. |
| Readiness | The completed summary can qualify in the window when it became ready. |
| Selection | Source participation, type and editorial policy decide whether it reaches the writing step. |
| Publication | The saved edition retains references and coverage details. Open the episode from its citation. |
| Delivery | Read the edition, enable its email option or request a read-aloud or discussion episode for a saved recap. |

A show can also publish its own [Episode Brief](/workflows/catalog/podcast-brief/). That output has its own trigger. [Trace a whole episode to a player](/workflows/catalog/media-to-player/).

**Source files** `api/src/feeds/dispatcher.ts`, `api/src/lib/podcastProcessing.ts`, `api/src/lib/recapCandidates.ts`.
