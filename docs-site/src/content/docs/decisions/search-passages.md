---
title: "Find records before loading passage highlights"
description: "Extracting a highlighted passage for every match in a long archive can delay the first page of results."
---

Extracting a highlighted passage for every match in a long archive can delay the first page of results.

## Decision

The reader pages the matching records and loads passages for visible items separately. A failed passage request can be retried on that result.

## Consequences

A result may initially have no excerpt. Wait for its passage or open the source before quoting it. Cursor completion and passage availability answer different questions.

[Related guide](/processing/search/) · [Decision index](/decisions/)

**Implementation** `src/hooks/useArticleSearch.ts`. Behavior reviewed 3 December 2026.
