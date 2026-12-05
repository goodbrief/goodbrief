---
title: "How do I customize the reader workspace?"
description: "Adjust the saved navigation, appearance and daily briefing context in Settings."
---

Open **Settings** from the reader. On a phone, **Back to settings** returns to the category list. Browser Back restores the previous reader or settings view. Open these paths on your reader installation.

| Category | Reader path | Controls |
| --- | --- | --- |
| Recaps | `/?panel=recaps&sub=editions` | Editions, schedules, output language, episode briefs and audio |
| Recaps → Sections | `/?panel=recaps&sub=sections` | Ordered modules, input bindings, prompts and widget data. The sidebar gears open `#weather` or `#watchlist`. |
| Sources & feeds | `/?panel=sources&sub=manage` | Per-source participation and processing, monitoring, import, newsletter inbox and health |
| Connections | `/?panel=connections&sub=assistants` | Assistant grants, provider credentials and X authorization |
| Notifications & delivery | `/?panel=delivery&sub=recap-email` | Edition and episode emails. Source review sets the review email interval. |
| Reading | `/?panel=reading&sub=appearance` | Theme, navigation, tags and Top Stories |
| Account & security | `/?panel=account&sub=profile` | Display name, scheduling zone, sign-in and security factors |
| Models & advanced | `/?panel=models&sub=features` | Feature models and prompts, fallback rules, budgets and usage |
| Administration | `/?panel=admin&sub=health` | Service health and account access for authorized administrators |

A watchlist change affects the live widget. A saved briefing retains the market and weather snapshot available when it was generated, so timestamps and instruments in an older edition can differ from the reader today.

[Daily context workflow](/workflows/catalog/daily-context/) · [Settings design decision](/decisions/settings-workspace/)

**Implementation** `src/hooks/useNavigationPreferences.ts`, `api/src/lib/marketQuotes.ts`.
