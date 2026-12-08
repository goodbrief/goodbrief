---
title: "Can an external agent deliver a report?"
description: "Deliver cited Markdown to an active channel with a stable identity and verify an identical retry."
answer: "An external agent can append a cited Markdown report to an active Agent News channel. The external system schedules the research, and GoodBrief retains the delivered article for reading, search and eligible recaps."
---

Create an Agent News channel in the reader or use `add_feed` with `feed_type: "agent_news"` and a sources grant. Give the writer the existing channel ID and a delivery grant. A delivery-only client can append to that channel without source-management rights.

Use `deliver_content` with the channel ID, a title, `content_markdown` including source links and a stable `delivery_id`. Supply the references in the report. If the response is lost, submit the identical payload with the same ID. A different payload under that identity conflicts.

To show an image in the report, write `![alt](chart.png)` in `content_markdown`. Choose descriptive alt text and attach one file named exactly `chart.png` to the returned article. Open or reopen the report after upload completion to see the image. This also works for previously delivered reports. The filename must be unique within that article and the file must be PNG, JPEG or WebP. A missing or ambiguous image leaves its alt text in the report.

The reader also accepts the stable `goodbrief://article_attachment/{id}` URI from completion as an image target for the same article. External remote image URLs are not auto-loaded in Agent News reports and remain as alt text; attach images to the article instead. Never put temporary upload or signed URLs in report content. To deliver a revised body through MCP, use a new delivery ID and attach its files to the new article.

Inspect the returned article. Enable source participation and select its placement if the report belongs in a [later edition](/workflows/cookbook/research-placement/). [Attach a file and verify its digest](/workflows/cookbook/report-with-attachment/).

**Source files** `api/src/lib/agentNews.ts`, `api/src/lib/mcpWriteTools.ts`.
