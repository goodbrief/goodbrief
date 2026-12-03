---
title: "Narrate a recap and listen through a private podcast feed"
description: "Render spoken text, generate audio, store the recording and play it in-app or via RSS."
---

Render spoken text, generate audio, store the recording and play it in-app or via RSS. The listing contains up to 50 recaps with audio. Check saved state after an interrupted request.

## When it runs

Explicit reader or MCP action on an existing recap. A podcast player subsequently requests the subscription.

## What you can change

Personal speech provider/model, voice and supported style. The UI can audition eligible voices, subscribe or rotate the listing link.

## From an MCP client

`list_audio_voices`, `update_user_settings`, `generate_recap_audio`, `list_recaps`. Obtain or rotate the subscription link in the app. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Narrate a weekly edition and find the same title in a podcast player.

**Source files** `api/src/lib/tts.ts`, `api/src/routes/tts.ts`, `api/src/routes/digests.ts`.
