---
title: "Can an evening edition skip repeated news?"
description: "Use optional comparison with published daily editions and check that material updates keep their evidence."
answer: "Yes. Optional novelty compares the current material with recently published briefing prose so a writer can skip a repeated event and retain a material update. It starts off and can be enabled per daily edition."
---

Enable novelty separately for the morning or evening edition. The comparison can include up to two recent published, non-test daily editions from the preceding 72 hours. It supplies prior prose as context, which consumes part of the model budget.

For example, two sources can repeat a count of four depots. A third can report that six now qualify. Check the saved inputs and the current citation when reviewing whether the writer kept the new count. Novelty can omit a fresh detail, so compare the evidence if a consequential update appears to be missing.

[Try the evening-updates recipe](/workflows/cookbook/evening-updates/).

**Source files** `api/src/lib/recapDeduplication.ts`, `api/src/lib/recapInputBudget.ts`.

**Related decisions** [Compare published briefing prose](/decisions/published-prose/)
