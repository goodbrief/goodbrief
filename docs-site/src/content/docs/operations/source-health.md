---
title: "How do I review a quiet source without losing history?"
description: "Distinguish a quiet poll from a failure and stop intake while retaining saved articles."
answer: "Use Source Health to inspect the last outcome and the source’s expected interval. You can keep a quiet source active or stop future intake while retaining the material already saved."
---

Open Source Health and inspect the last check, expected publishing interval, failure class and next eligibility. A seasonal feed can be healthy during a long quiet period. A provider authentication or quota failure needs different action from a missing publisher feed.

Choose **Keep** for a source you still want checked, or stop following to pause intake while preserving articles, tags and annotations. Automated cleanup requires prior notice, elapsed grace and fresh evidence. Agent decisions use the current source version so an old review cannot overwrite a newer one.

[Pause a source with its history](/workflows/cookbook/pause-with-history/) · [Review a seasonal source](/workflows/cookbook/review-seasonal/)

**Source files** `api/src/lib/sourceHealthMaintenance.ts`, `api/src/lib/mcpHealthTools.ts`.

**Related decisions** [Keep saved evidence after stopping a source](/decisions/stop-following/)
