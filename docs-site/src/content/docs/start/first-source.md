---
title: "How do I read my first feed?"
description: "Preview, follow and sync an RSS feed on your GoodBrief installation, then tag a saved article."
answer: "Use the reader on your installation to preview and follow a public feed. Once it syncs, you can read and tag the saved articles before supplying a model key."
---

1. Sign in to the reader on your GoodBrief installation. Open **Add Feed**, enter a reachable RSS or Atom URL and preview its items.
2. Follow the feed using direct retrieval. Sync the source or wait for its next eligible check. Open the source in the reader and compare a saved article’s title with the preview.
3. Open the article, add a tag and select that tag in the library. If no items appear, check the source’s sync outcome in [Source Health](/operations/source-health/). An unchanged feed can return no new articles.
4. For multiple subscriptions, review the parsed feed list and categories before importing an OPML file.

### A sample to recognize

The [CC0 sample feed](/samples/release-notes.xml) describes a fictional return-tote trial. Its newest item is “The seventh depot logs a handoff.” Serve the XML at a reachable HTTP(S) address if you want to test intake. Its article links use a reserved example domain. The sample dates are historical, so use a current feed when testing a new briefing window.

Continue to [your first briefing](/start/first-briefing/). **Source files** `src/components/AddFeedDialog.tsx`, `api/src/feeds/adapters/rss.ts`, `src/components/FeedImporter.tsx`.
