---
title: "How do I customize the reader workspace?"
description: "Adjust the saved navigation, appearance and daily briefing context in Settings."
---

Open Settings from the reader and select the section for navigation, appearance or daily context. On smaller screens, return to the section list to switch settings. A panel URL can reopen the same section while preserving a path back to the reader.

A watchlist change affects the live widget. A saved briefing retains the market and weather snapshot available when it was generated, so timestamps and instruments in an older edition can differ from the reader today.

[Daily context workflow](/workflows/catalog/daily-context/) · [Settings design decision](/decisions/settings-workspace/)

**Implementation** `src/hooks/useNavigationPreferences.ts`, `api/src/lib/marketQuotes.ts`.
