---
title: "Resolve references from collected story evidence"
description: "A writer can mistype a link or cite material outside the evidence gathered by a check."
---

A writer can mistype a link or cite material outside the evidence gathered by a check. Either makes the report difficult to verify.

## Decision

The research pipeline associates references with the collected evidence and keeps the server supplying all final URLs. Before validation, citation normalisation maps `evidence:ID` references (including grouped IDs), raw URLs matching a selected evidence URL after normalisation (HTTP vs HTTPS, host case, default ports, trailing path slashes, fragments, and common tracking parameters), selected library reader links (`/?article=<id>`), grounding-redirect URLs and unambiguous publisher URLs for unresolved grounding redirects, Markdown link titles, angle-bracket destinations, reference-style definitions, footnotes, and autolinks to the stored canonical evidence URL. Links that cannot be mapped to a selected evidence item — including unknown `evidence:` IDs and unsafe schemes (`javascript:`, `data:`, `vbscript:`, `file:`) — downgrade to plain text, and unmatched bare URLs, bare `www.` mentions, and leftover `evidence:` prose tokens are neutralised so they cannot render as unverified links. Final validation still guarantees that every link remaining in both the report and current understanding is an exact selected evidence URL, rejects raw HTML tags, and requires an inline citation from selected evidence in every recorded report, including a partial check, when evidence is available. Grounded metric lookups reuse the same strict grounding-redirect resolver. A reader can open the cited source for a decision or published update.

## Consequences

Matching a source establishes provenance without failing reports over harmless URL variations or unlinked domain mentions. The reader still needs to check that its content supports the assertion and that the source has authority for it.

[Related guide](/processing/followed-stories/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/storyEvidence.ts`, `api/src/lib/storyResearch.ts`, `api/src/lib/storyMetrics.ts`, `api/src/lib/metricBatch.ts`. Behavior reviewed 21 December 2026.
