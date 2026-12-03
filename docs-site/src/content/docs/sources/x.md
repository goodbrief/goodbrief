---
title: "How should I configure X News polling?"
description: "Choose recent or complete coverage, set a polling cadence and check your personal account’s retrieval activity."
answer: "Choose the query, coverage window, cadence and underlying-post limit for each X News source. Retrieval uses your personal X access, so check returned-object counts when adjusting how often a query runs."
---

A complete news scan covers the supported seven-day window. Recent scans overlap earlier requests, widen after downtime and periodically revisit the full window. Choose a result limit and cap underlying posts per story. A cap of zero skips optional underlying-post reads during polling.

Account timelines are a separate source type. They use a saved cursor and exclude replies, including continuations in self-replies. In a connected client use `get_x_usage` to compare returned objects over equal periods. Repeated reads count, so object counts alone cannot establish a provider bill.

[Compare retrieval activity](/workflows/cookbook/reduce-x-polling/) · [Account timeline controls](/workflows/catalog/x-account/)

**Source files** `api/src/lib/xPolicy.ts`, `api/src/lib/xUsage.ts`, `api/src/feeds/adapters/x.ts`.
