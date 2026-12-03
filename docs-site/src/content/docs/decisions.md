---
title: "Workflow design decisions"
description: "The trade-offs behind readiness, retained history, personal keys and paid retries."
---

| Choice | What the reader gains | Trade-off |
| --- | --- | --- |
| Admit media on readiness | A long-running analysis can enter a later edition. | Its original publication date can precede the coverage window. [Input selection](/processing/recap-inputs/) |
| Compare published prose for novelty | Repeated stories can be recognized across different article URLs. | Prior prose consumes context and a writer can miss a new detail. [Novelty](/processing/novelty/) |
| Preserve articles when intake stops | Earlier citations, tags and annotations remain usable. | Stopping a feed does not reclaim the space for its history. [Source Health](/operations/source-health/) |
| Stop on uncertain spend | A lost provider response cannot trigger unlimited automatic charges. | A person may need to decide whether to retry. [Recap recovery](/operations/recap-recovery/) |
| Use personal provider access | The reader chooses the capable route and budget. | Processing needs separate provider setup. [Provider credentials](/personalization/byok/) |
| Grant each client its own rights | A report writer can deliver with a narrower grant than a library editor. | After a grant change the client may need to rediscover tools. [MCP permissions](/mcp/scopes/) |

The public release is planned under the MIT licence. Feedback and feature proposals go through issues. External pull requests are closed to contributions for now.

## Decision records

- [Compare published briefing prose](/decisions/published-prose/)
- [Admit media when its analysis becomes ready](/decisions/readiness/)
- [Measure the complete recap request](/decisions/input-budget/)
- [Review a monitoring plan before scheduling](/decisions/story-consent/)
- [Resolve references from collected story evidence](/decisions/story-citations/)
- [Keep independent outcomes for chart series](/decisions/partial-charts/)
- [Keep saved evidence after stopping a source](/decisions/stop-following/)
- [Find records before loading passage highlights](/decisions/search-passages/)
- [Narrate a saved edition on request](/decisions/on-demand-audio/)
- [Keep settings inside the reader workspace](/decisions/settings-workspace/)
- [Track the read state of each edition](/decisions/read-state/)
- [Keep test editions separate from scheduled slots](/decisions/calendar-slots/)
- [Stop retries after uncertain provider spend](/decisions/uncertain-spend/)
- [Use personal credentials for reader work](/decisions/personal-keys/)
- [Authorize each MCP connection separately](/decisions/client-grants/)
- [Process untrusted PDFs in a bounded worker](/decisions/pdf-worker/)
