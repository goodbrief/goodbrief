---
title: "How do I monitor a question over time?"
description: "Configure evidence, material-change criteria, milestones and charts for a followed story."
answer: "A followed story checks a saved question against an evidence scope and publication rule. Each run can record a quiet outcome or produce a sourced update, and a chart can retain dated observations alongside the narrative."
---

Write an answerable question, choose the allowed evidence and define what merits publication. Review the proposed monitoring plan, set its calendar and save it. A proposal alone does not start a schedule.

Read run history to distinguish a quiet check, a failure and a published update. Open the evidence for a change before relying on it. Add a milestone for a one-time event or an expiry to end scheduled checks. For a numerical question, define the period and unit and inspect each observation’s source and revision.

Activity labels a quiet run **Partial check** when some requested checks could not be verified. Read the report and current understanding for the gaps. An unverified check gives no assurance that nothing changed. Scheduled web research can retry once to look for missing evidence. If gaps remain, a usable report follows your saved publication rule. A partial report leaves the list of reported one-time milestones unchanged.

[Monitor a launch](/workflows/cookbook/monitor-a-launch/) · [Maintain a manual time series](/workflows/cookbook/tracking-a-number/)

**Source files** `api/src/lib/storyPolicy.ts`, `api/src/lib/storyResearch.ts`, `api/src/lib/metricObservations.ts`.

**Related decisions** [Review a monitoring plan before scheduling](/decisions/story-consent/) · [Resolve references from collected story evidence](/decisions/story-citations/) · [Keep independent outcomes for chart series](/decisions/partial-charts/)
