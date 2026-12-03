---
title: "Retire a source from the schedule"
description: "Read get_source_health, submit a current stop decision through apply_source_health_decisions, and verify that an old article and its annotations still open."
---

**Before you start.** Article read and sources.

Read `get_source_health`, submit a current stop decision through `apply_source_health_decisions`, and verify that an old article and its annotations still open. Stop preserves the source and its old items. Permanent deletion is a separate action.

**Check the result.** Reopen an old article, its tags and a saved note. Inspect the source state to confirm that future intake is paused.

[Diagnose and retry source or processing failures](/workflows/catalog/health-work/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/mcpHealthTools.ts`, `api/src/lib/sourceHealthActions.ts`.
