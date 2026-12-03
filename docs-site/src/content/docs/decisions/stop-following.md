---
title: "Keep saved evidence after stopping a source"
description: "A source may have stopped publishing while old items still support annotations, reports and briefing citations."
---

A source may have stopped publishing while old items still support annotations, reports and briefing citations.

## Decision

Stopping a source pauses future intake and preserves its saved articles. Permanent deletion has its own action and confirmation.

## Consequences

Resuming can only fetch material the publisher still makes available. Before resuming a long-paused source, compare its last saved article with the current upstream window.

[Related guide](/operations/source-health/) · [Decision index](/decisions/)

**Implementation** `src/components/SourceFollowingControl.tsx`. Behavior reviewed 3 December 2026.
