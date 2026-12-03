---
title: "Compare published briefing prose"
description: "A briefing can consider several articles about the same event and publish just one observation."
---

A briefing can consider several articles about the same event and publish just one observation. Remembering all candidates as coverage would suppress facts the reader never saw.

## Decision

When novelty is enabled, the writing step receives recent published daily prose as comparison material. Current sources still have to support the new edition’s claims.

## Consequences

This takes input space and leaves a judgment call to the model. If an update disappears, look for it first in the current inputs and then in the earlier prose.

[Related guide](/processing/novelty/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/recapDeduplication.ts`. Behavior reviewed 3 December 2026.
