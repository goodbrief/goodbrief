---
title: "How can I listen to a briefing in a podcast player?"
description: "Narrate one saved edition and subscribe to the private feed of available recordings."
answer: "Request narration for a saved recap and then add your private feed to a podcast player. A written edition appears in that feed once it has a saved recording."
---

1. Choose a speech provider and supported voice. Open a saved recap and request narration, or use `generate_recap_audio` with AI actions. Narration requests are bounded to 120,000 characters and 40 speech chunks.
2. Check the edition for a saved recording. A lost response does not establish whether the provider completed a paid step.
3. Copy your personal podcast subscription URL into a player’s “add feed by URL” control. Keep that URL private. The feed lists up to 50 recaps with audio.

[Listen to one edition](/workflows/cookbook/listen-to-a-brief/) · [Read the written edition](/delivery/reader-and-email/)

**Source files** `api/src/routes/digests.ts`, `api/src/routes/podcast.ts`.

**Related decisions** [Narrate a saved edition on request](/decisions/on-demand-audio/)
