---
title: "Which sources can GoodBrief follow?"
description: "Find the intake method, timing and first saved result for a source."
answer: "GoodBrief polls feeds, receives newsletters, accepts agent reports and imports saved material. The intake method determines whether you should sync a source, wait for delivery or inspect a processing job."
---

| Intake | Examples | First result to inspect |
| --- | --- | --- |
| Poll | RSS/Atom, video channels or playlists, podcast feeds, PDF issue discovery | A source item or pending media record |
| Scheduled comparison | Monitored webpages, prediction events, X account timelines and news queries | A baseline, new snapshot or saved article |
| Receive | A publisher newsletter sent to the source address | An issue in that newsletter’s collection |
| Deliver | An external writer sends an Agent News report | One article per stable delivery identity |
| Import or save | OPML subscriptions, bookmarks, notes and files | Reviewed subscriptions, saved pages or notes with originals |
| Derive | A story check or media processing completes | A sourced story update, ready summary or Episode Brief |

Start with the [intake guides](/workflows/catalog/#sources-and-intake) for per-source controls and MCP coverage. To handle a newsletter format or provide a crawler for a specific URL, see [Adapters](/adapters/).

**Source files** `api/src/feeds/registry.ts`, `api/src/routes/content.ts`, `api/src/lib/agentNews.ts`.
