---
title: "Keep test editions separate from scheduled slots"
description: "Testing a Friday briefing on Thursday should leave Friday’s scheduled delivery due."
---

Testing a Friday briefing on Thursday should leave Friday’s scheduled delivery due. Clock changes can also make a simple hours-since-last-run calculation ambiguous.

## Decision

Use local calendar cutoffs for the scheduled period and mark test editions separately. Test output can be inspected before the production slot is reached.

## Consequences

A saved test and a due slot can coexist. Check the slot status and email option separately when verifying a test.

[Related guide](/concepts/schedules/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/recapCalendar.ts`. Behavior reviewed 3 December 2026.
