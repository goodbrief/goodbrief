---
title: "Use personal credentials for reader work"
description: "Interactive and scheduled research both consume provider capacity."
---

Interactive and scheduled research both consume provider capacity. A hidden shared fallback would separate the work from the reader’s chosen budget.

## Decision

Use personal credentials for model work and paid retrieval. The YouTube metadata service is an explicit shared exception. Video analysis still requires a suitable personal route.

## Consequences

Configure provider access before starting a paid workflow. A missing key can leave a saved source readable while its analysis is pending.

[Related guide](/personalization/byok/) · [Decision index](/decisions/)

**Implementation** `api/src/lib/llmCredentials.ts`. Behavior reviewed 3 December 2026.
