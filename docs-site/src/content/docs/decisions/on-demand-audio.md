---
title: "Narrate a saved edition on request"
description: "A reader may use email for most editions and want audio for only one."
---

A reader may use email for most editions and want audio for only one. Automatically narrating every edition would pay for unused recordings.

## Decision

Request a format from an existing recap. Read-aloud uses the saved text. Discussion uses a script that the edition model reviews against the recap before synthesis. Each format has its own generation lock and enclosure.

## Consequences

The first listener waits for generation. After a lost response, inspect saved audio state before making another paid request.

[Related guide](/delivery/podcast-feed/) · [Decision index](/decisions/)

**Implementation** `api/src/routes/digests.ts`. Behavior reviewed 3 December 2026.
