---
title: "Stop retries after uncertain provider spend"
description: "A timeout can occur after the provider accepted paid work."
---

A timeout can occur after the provider accepted paid work. Immediately resending the request could repeat both the charge and the work.

## Decision

Persist completed steps and inspect the status of the slot. When the paid outcome is uncertain, automatic retry stops for a human decision. Allowlisted transient network drops with no HTTP response (such as `ECONNRESET` or `EPIPE`) use the bounded per-slot retry schedule (up to three attempts, reusing completed steps), while caller or model deadlines, HTTP 500/502/504 responses, and crashed pending steps still stop for review.

## Consequences

An overdue edition may need intervention. Review the saved checkpoints and potential duplicate charge before authorizing recovery.

[Related guide](/operations/recap-recovery/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/recapRecovery.ts`. Behavior reviewed 18 December 2026.
