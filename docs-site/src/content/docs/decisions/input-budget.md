---
title: "Measure the complete recap request"
description: "A fixed prefix of a long report can omit its conclusion."
---

A fixed prefix of a long report can omit its conclusion. Shortening every input in advance also discards useful text from editions that already fit.

## Decision

The planner accounts for instructions, history, source headers and text against the selected model’s budget. It can condense selected sources when required.

## Consequences

Condensation costs additional work and can lose detail. Open the source and its saved coverage details for a claim that depends on the closing paragraphs.

[Related guide](/processing/recap-inputs/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/recapInputBudget.ts`. Behavior reviewed 3 December 2026.
