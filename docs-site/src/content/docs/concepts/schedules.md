---
title: "When is an item due for a briefing or story check?"
description: "Distinguish coverage windows from execution, readiness and delivery times."
---

Daily recap windows follow the reader’s saved time zone. A reader using the installation default gets the server’s scheduling zone, which defaults to `Europe/Zurich`. With paired morning and evening editions, the partner cutoff sets the boundary on eligible days. Independent mode uses the edition’s own previous scheduled cutoff. Across a clock change, look up the local cutoff for each day. Subtracting a fixed 24 hours can pick the wrong instant.

Stories have a separate calendar with their own time zone, milestones and expiry. Source polling checks its own eligibility. A publisher email or an Agent News delivery arrives on an event. Neither needs to wait for a news edition’s clock.

Inspect the intended slot, job outcome, saved edition and delivery result in order. A preview can save a test edition while the real slot is still due. [Scheduling time zone](/self-host/scheduling-time-zone/) · [Compare paired and independent periods](/workflows/cookbook/paired-shift/) · [Recap recovery](/operations/recap-recovery/)

**Source files** `api/src/lib/recapCalendar.ts`, `api/src/lib/storyPolicy.ts`, `api/src/feeds/schedule.ts`.

**Related decisions** [Keep test editions separate from scheduled slots](/decisions/calendar-slots/)
