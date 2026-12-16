---
title: "How can I listen to a briefing in a podcast player?"
description: "Generate a read-aloud episode or a multi-host discussion and subscribe to the private feed."
answer: "Open a saved recap, generate an enabled audio format and add your private feed to a player. Each verified recording appears as its own episode."
---

1. Set up your [personal providers](/personalization/byok/). Both formats use speech generation and transcription. Discussion also uses the edition’s text model for scripting and factual review. Retries can consume additional quota.
2. In What’s New, choose **Generate read-aloud episode** or, once discussion is configured and enabled for that edition, **Generate discussion episode**. [Edit the formats and pronunciation](/personalization/recap-customization/#podcast-formats) under **Recaps → Editions**. The Listen link in a recap email selects read-aloud when available.
3. Wait for the saved status. After an interruption, reopen the recap or use its status check. A recording in one format does not complete the other.
4. Add your personal subscription URL to your podcast player. Keep the URL private. The feed lists up to 50 saved recordings, including any existing read-aloud episodes.

Both formats spell out amounts, scales, currencies, percentages and units in English and remove redundant handles. They also read versions such as `v1.9.0`, names such as `GLP-1`, year phrases such as `mid-2027`, clock times such as `13:51` and common abbreviations such as `GPU` and `SAFE`. Your dictionary takes precedence over built-in readings. Edition overrides take priority over both.

A slash between words is read as “slash” unless the dictionary specifies a reading. Two positive numbers of one or two digits each, such as `9/4`, are read literally as “nine slash four”. Spell out the date or fraction if you want a particular meaning. Longer slash dates, unknown acronyms and stray symbols in spoken text stop synthesis.

A discussion checks each spoken figure against its cited section. An unfamiliar abbreviation elsewhere in that section can stay unspoken. A **turn** error identifies speech that needs correction. A **source section** error means GoodBrief could not reliably extract figures from that section, so it stops without asking the model to rewrite the script.

Each episode is limited to 120,000 characters and 40 initial speech chunks. A long sentence may split at a clause boundary. A clause that cannot fit is refused. The checker compares transcribed facts and names, checks for missing endings and retries failed turns twice, using individual sentences on the last attempt. Empty or inconclusive results block publication. Automated review can miss errors or reject correct speech. Check the written recap for exact wording.

[Listen to one edition](/workflows/cookbook/listen-to-a-brief/) · [Read the written edition](/delivery/reader-and-email/)

**Source files** `api/src/recapAudio/`, `api/src/lib/tts.ts`, `api/src/routes/podcast.ts`.

**Related decisions** [Narrate a saved edition on request](/decisions/on-demand-audio/)
