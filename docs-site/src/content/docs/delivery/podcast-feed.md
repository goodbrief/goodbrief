---
title: "How can I listen to a briefing in a podcast player?"
description: "Generate a read-aloud episode or a multi-host discussion and subscribe to the private feed."
answer: "Open a saved recap, generate an enabled audio format and add your private feed to a player. Each verified recording appears as its own episode."
---

1. Set up your [personal providers](/personalization/byok/). Both formats use speech generation and transcription. Discussion also uses the edition’s text model for scripting and factual review. Retries can consume additional quota.
2. In What’s New, choose **Generate read-aloud episode** or, once discussion is configured and enabled for that edition, **Generate discussion episode**. [Edit the formats and pronunciation](/personalization/recap-customization/#podcast-formats) under **Recaps → Editions**. The Listen link in a recap email selects read-aloud when available.
3. Wait for the saved status. After an interruption, reopen the recap or use its status check. A recording in one format does not complete the other.
4. Add your personal subscription URL to your podcast player. Keep the URL private. The feed lists up to 50 saved recordings, including any existing read-aloud episodes.

The English speech normalizer spells out amounts, scales, currencies, percentages and units. It removes redundant handles and applies your dictionary. Unrecognized symbols and risky identifiers stop synthesis. A failed turn number can help you check the source and update pronunciations before trying again.

Each episode is limited to 120,000 characters and 40 initial speech chunks. A long sentence may split at a clause boundary. A clause that cannot fit is refused. The checker compares transcribed facts and names, checks for missing endings and retries failed turns twice, using individual sentences on the last attempt. Empty or inconclusive results block publication. Automated review can miss errors or reject correct speech. Check the written recap for exact wording.

[Listen to one edition](/workflows/cookbook/listen-to-a-brief/) · [Read the written edition](/delivery/reader-and-email/)

**Source files** `api/src/recapAudio/`, `api/src/lib/tts.ts`, `api/src/routes/podcast.ts`.

**Related decisions** [Narrate a saved edition on request](/decisions/on-demand-audio/)
