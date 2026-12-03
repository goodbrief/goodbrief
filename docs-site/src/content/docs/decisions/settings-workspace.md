---
title: "Keep settings inside the reader workspace"
description: "Readers need a predictable way back to their library after configuring a source or edition, including on a small screen."
---

Readers need a predictable way back to their library after configuring a source or edition, including on a small screen.

## Decision

Settings sections use workspace navigation and panel URLs. Consequential actions such as permanent deletion retain their own confirmation.

## Consequences

Opening a section and confirming an action are separate steps. A link to a settings panel can guide a reader to the choice without carrying out the change.

[Related guide](/personalization/workspace/) · [Decision index](/decisions/)

**Implementation** `src/components/settings/SettingsSectionHeader.tsx`. Behavior reviewed 3 December 2026.
