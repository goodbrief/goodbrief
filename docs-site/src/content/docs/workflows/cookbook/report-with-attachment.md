---
title: "Send a report and verify its file"
description: "Start with the saved result of deliver_content and a file whose bytes and size you know."
---

**Before you start.** Delivery. Optional OCR needs AI actions.

1. Choose a file whose bytes and size you know. To embed an image, write `![alt](chart.png)` in `content_markdown`, replacing the alt text and filename with your own. Pick a unique filename and keep its spelling and case for the upload. Deliver the report and save the returned article ID.

2. Call `prepare_agent_news_attachment`. Stage a file of up to 128 KiB with `upload_agent_news_attachment`, or transfer a larger supported file with the returned upload instructions. Complete with `complete_agent_news_attachment`.

3. Compare the returned digest against the file you supplied. Open the saved report to see the completed PNG, JPEG or WebP inline. All attachments are available on the Files tab. Never put temporary upload or signed URLs in report content. OCR is an additional paid action with its own permission.

[Attach evidence to a delivered report](/workflows/catalog/agent-files/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/articleAttachmentUploads.ts`, `api/src/lib/mcpWriteTools.ts`.
