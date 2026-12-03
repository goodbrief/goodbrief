---
title: "Analyze a publication issue"
description: "Choose a supported publication source or a single PDF issue. Visual issue analysis needs a compatible personal model."
---

**Before you start.** Sources for preview, library and AI actions for import.

1. Choose a supported publication source or a single PDF issue. Visual issue analysis needs a compatible personal model.

2. For a subscription, inspect the candidates with `preview_publication_source`. For a file, use `prepare_publication_upload`, transfer the original and call `import_publication`.

3. Compare the saved analysis with a chart or table in the original. Only completed analysis qualifies the issue as ready for a briefing.

[Analyze a PDF issue visually](/workflows/catalog/publication-analysis/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/routes/publications.ts`, `api/src/lib/publicationProcessing.ts`.
