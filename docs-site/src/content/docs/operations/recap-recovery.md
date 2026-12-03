---
title: "Should I retry a delayed or missing briefing?"
description: "Inspect slot status, test runs, paid checkpoints and delivery before requesting recovery."
answer: "Check the saved slot and its latest processing outcome first. GoodBrief reuses matching checkpoints and stops automatic retries when a paid provider outcome is uncertain."
---

Open recap status in the reader or call `get_recap_status` with recap reads. Identify the edition, intended calendar slot and last recorded run. A due time, queued job, saved edition and sent email are distinct observations.

A test can produce a labeled edition and email without fulfilling a scheduled slot. Catch-up targets the latest enabled slot and can reuse saved progress. If the provider may already have performed paid work, inspect the status and acknowledge potential cost before requesting an authorized retry.

[Recover a stopped slot](/workflows/cookbook/paid-recovery/) · [Test and catch up](/workflows/catalog/preview-recovery/)

**Source files** `api/src/lib/recapStatus.ts`, `api/src/routes/digests.ts`.

**Related decisions** [Stop retries after uncertain provider spend](/decisions/uncertain-spend/)
