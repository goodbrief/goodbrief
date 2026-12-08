---
title: "How do I follow and analyze PDF issues?"
description: "Preview publication discovery, retain the original PDF and check when visual analysis is ready."
---

Preview a supported publication archive or feed and inspect the issue dates before following it. The initial issue limit lets you bound the first intake. Discovery deduplicates candidates and queues eligible issues. Finding the PDF and completing its analysis happen at different times.

To analyze a specific file, stage the PDF and import the issue. Visual issue analysis is bounded to 30 PDF chunks per issue; if an image-heavy PDF exceeds that cap, processing stops cleanly so you can split the file or use native indexing and OCR instead. Open the saved original beside the analysis and check a table, figure or quoted passage against its page. A completed issue can enter a briefing even if the publication date predates the current coverage window.

To search an attached PDF without producing an issue brief, use native indexing and optional OCR. [Analyze one issue](/workflows/cookbook/issue-to-brief/) · [Index documents](/processing/documents/)

**Implementation** `api/src/lib/publicationSources.ts`, `api/src/routes/publications.ts`, `api/src/lib/publicationProcessing.ts`.
