---
title: "How do change trackers decide to publish?"
description: "Compare a webpage baseline with later snapshots or track movements in a prediction event."
---

For a webpage, choose what to extract. A version table is easier to compare when the schema identifies a stable release label and version. Review the proposed schema, run the first capture, then compare the next capture after the page changes. Change-report HTML passes through strict mode of the shared server sanitizer before storage. Retrieval and model analysis can incur provider costs according to the source configuration.

For a prediction event, inspect snapshots and submarkets. Discovery and resolution can produce an article. An absolute change of at least five percentage points can also qualify. A quieter check can still add to chart history.

Check the source’s calendar and last outcome before interpreting a missing article. [Monitor a version table](/workflows/cookbook/page-change/) · [Explain a quiet prediction tracker](/workflows/cookbook/probability-watch/)

**Implementation** `api/src/feeds/adapters/crawler.ts`, `api/src/lib/emailHtml.ts`, `api/src/lib/promptFence.ts`, `api/src/lib/polymarket.ts`, `api/src/feeds/schedule.ts`.
