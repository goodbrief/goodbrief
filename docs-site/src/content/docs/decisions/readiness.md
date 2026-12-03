---
title: "Admit media when its analysis becomes ready"
description: "An episode may arrive before a briefing closes but finish transcription and summarization after delivery."
---

An episode may arrive before a briefing closes but finish transcription and summarization after delivery. An arrival-only window would lose the completed evidence.

## Decision

The candidate query can admit newly ready media in a later window while preserving the original date and ordinary article age checks.

## Consequences

An older date beside a new citation is expected. Inspect completion time as well as arrival when explaining the selection.

[Related guide](/processing/recap-inputs/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/recapCandidates.ts`. Behavior reviewed 3 December 2026.
