---
title: "Track the read state of each edition"
description: "Opening the editions list does not establish which report a reader has finished."
---

Opening the editions list does not establish which report a reader has finished. Opening a cited article is a different reading action.

## Decision

Each saved edition has an explicit, reversible read state. A client can set that state separately from the source articles.

## Consequences

A reader switching between an edition and its sources may see different unread indicators. Check the entity ID before updating a reading checkpoint.

[Related guide](/delivery/reader-and-email/) · [Decision index](/decisions/)

**Implementation** `src/components/WhatsNew.tsx`. Behavior reviewed 3 December 2026.
