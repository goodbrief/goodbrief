---
title: "Handle an uncertain paid result"
description: "Check the scheduled slot, completed steps and possible duplicate cost before retrying a paid recap."
---

**Before you start.** Recap read and AI actions for `generate_recap`.

Inspect `get_recap_status` and recent notices. Open the stopped slot and read the recorded last outcome. Identify the saved steps and the acknowledgment required before retrying.

**Check the result.** Inspect whether the slot is stopped, retrying or complete. If a paid outcome is uncertain, obtain explicit approval for potential duplicate charges before setting a retry flag.

[Test, catch up or recover a scheduled edition](/workflows/catalog/preview-recovery/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/recapRecovery.ts`.
