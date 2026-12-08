---
title: "Resolve references from collected story evidence"
description: "A writer can mistype a link or cite material outside the evidence gathered by a check."
---

A writer can mistype a link or cite material outside the evidence gathered by a check. Either makes the report difficult to verify.

## Decision

The research pipeline associates references with the collected evidence. Validation checks inline links, reference-style definitions, autolinks, and bare URLs in both the report and current understanding against the verified evidence URL set, and rejects raw HTML tags. Grounded metric lookups reuse the same strict grounding-redirect resolver. A reader can open the cited source for a decision or published update.

## Consequences

Matching a source establishes provenance. The reader still needs to check that its content supports the assertion and that the source has authority for it.

[Related guide](/processing/followed-stories/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/storyEvidence.ts`, `api/src/lib/storyResearch.ts`, `api/src/lib/storyMetrics.ts`, `api/src/lib/metricBatch.ts`. Behavior reviewed 8 December 2026.
