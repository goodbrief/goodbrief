---
title: "How can I listen to a briefing in a podcast player?"
description: "Generate a read-aloud episode or a multi-host discussion and subscribe to the private feed."
answer: "Open a saved recap, generate an enabled audio format and add your private feed to a player. Each saved recording appears as its own episode."
---

1. Set up your [personal providers](/personalization/byok/). Both formats use speech generation. Discussion also uses the edition’s text model for scripting and factual review. Retries can consume additional quota.
2. In What’s New, choose **Generate read-aloud episode** or, once discussion is configured and enabled for that edition, **Generate discussion episode**. [Edit the formats](/personalization/recap-customization/#podcast-formats) under **Recaps → Editions**. The Listen link in a recap email selects read-aloud when available.
3. Wait for the saved status. After an interruption, reopen the recap or use its status check. If generation stops without saving audio, you’ll see an error and can choose **Generate** again once the last progress update is more than 31 minutes old for read-aloud or 75 minutes old for discussion. A recording in one format does not complete the other.
4. Add your personal subscription URL to your podcast player. Keep the URL private. The feed lists up to 50 saved recordings, including any existing read-aloud episodes.

Read-aloud sends the recap text to your speech provider after removing Markdown. Discussion sends each reviewed turn to the voice you chose for that host. GoodBrief requests English speech and text normalization from xAI so the provider can expand numbers, abbreviations and symbols. Check the written recap for exact figures and names.

Gemini uses 3.8 Flash TTS by default. For read-aloud, GoodBrief groups whole sentences into requests of up to 1,500 characters. It splits longer sentences at clause or word boundaries when possible. Shorter requests can use more of your daily call quota.

Each episode is limited to 120,000 characters. Read-aloud allows up to 160 requests with Gemini or 40 with xAI or OpenRouter. Discussions allow up to 40 turns. GoodBrief saves an episode after all requests finish.

[Listen to one edition](/workflows/cookbook/listen-to-a-brief/) · [Read the written edition](/delivery/reader-and-email/)

**Source files** `api/src/recapAudio/`, `api/src/lib/tts.ts`, `api/src/routes/podcast.ts`.

**Related decisions** [Narrate a saved edition on request](/decisions/on-demand-audio/)
