---
title: "How do I find text in a scan or slide deck?"
description: "Use native extraction, revision-bound previews and optional paid OCR on saved attachments."
answer: "Start with the native text index and open the matching page or slide. If a scan has insufficient text, run optional OCR and verify the resulting passage against the retained original."
---

Attach a supported document to an owned article and inspect its indexed text. PDF pages with text can produce searchable page hits. Deck extraction includes slide text, tables and speaker notes. Use native reindex after an extraction change.

For a scan, inspect the native result first, then request OCR for the pages that need it. OCR uses a compatible personal model and additional grants. Completed pages remain available after cancellation. Reopen the preview at its new revision and compare a quoted passage with the original page.

[Scan to cited evidence](/workflows/cookbook/scan-to-evidence/) · [Visual issue analysis](/workflows/catalog/publication-analysis/)

**Source files** `api/src/lib/pptxText.ts`, `api/src/lib/attachmentOcr.ts`, `api/src/lib/attachmentPreview.ts`.

**Related decisions** [Process untrusted PDFs in a bounded worker](/decisions/pdf-worker/)
