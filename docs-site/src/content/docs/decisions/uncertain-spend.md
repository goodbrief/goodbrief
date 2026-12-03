---
title: "Stop retries after uncertain provider spend"
description: "A timeout can occur after the provider accepted paid work."
---

A timeout can occur after the provider accepted paid work. Immediately resending the request could repeat both the charge and the work.

## Decision

Persist completed steps and inspect the status of the slot. When the paid outcome is uncertain, automatic retry stops for a human decision.

## Consequences

An overdue edition may need intervention. Review the saved checkpoints and potential duplicate charge before authorizing recovery.

[Related guide](/operations/recap-recovery/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/recapRecovery.ts`. Behavior reviewed 3 December 2026.
