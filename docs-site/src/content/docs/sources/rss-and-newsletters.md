---
title: "When should I poll a feed or wait for a newsletter?"
description: "Follow RSS and Atom, import an OPML list, or receive a publisher’s mail at a source-specific address."
---

**RSS and Atom.** Preview the feed, follow it and sync. A successful poll may contain only previously saved entries. Feed parsers accept only `http:` and `https:` item links, and hidden HTML elements, comments, and invisible Unicode are stripped before storage and model input. If an item is an excerpt, inspect the source’s full-text settings before enabling an optional retrieval provider. For a list of feeds, preview the subscriptions and folders in an OPML import.

**Publication dates.** A new item with a missing or invalid date gets the time of its first sync. Later syncs keep the stored date unless the publisher supplies a usable date for the same URL. GoodBrief caps future dates at the time of the sync.

**Newsletters.** Create a newsletter source and copy its receiving address into the publisher’s subscription form. Complete any publisher confirmation. The first useful check is whether an issue has arrived under the intended source. Incoming HTML is treated as untrusted content and sanitized to remove hidden elements, comments, non-content tags, and invisible Unicode before saving (inherited text styling such as `font-size:0` on a layout wrapper removes only the text it hides, not visible child blocks or images) reader articles or returning newsletter archive HTML over MCP. An agent can create the source, but publisher signup remains a separate step.

Both paths save reader articles. Set recap participation on the source and check a later edition’s inputs. [First RSS feed](/start/first-source/) · [Put a newsletter into a briefing](/workflows/cookbook/newsletter-to-edition/)

**Implementation** `api/src/feeds/adapters/rss.ts`, `api/src/routes/content.ts`, `src/components/FeedImporter.tsx`.
