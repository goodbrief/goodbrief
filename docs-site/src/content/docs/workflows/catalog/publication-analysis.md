---
title: "Analyze a PDF issue visually"
description: "Follow an uploaded PDF through visual analysis, inspect its original and check briefing readiness."
---

For an upload, stage the PDF and import it. Keep the private original, split bounded page ranges, analyze text, diagrams and tables, then synthesize an issue brief. Completed analysis makes the issue recap-ready.

## When it runs

Pending issue worker (one at a time), manual reprocessing or one-off PDF import.

## What you can change

Source/collection, discovery versus manual upload, source-specific model and additional instructions, automatic processing and recap inclusion.

## From an MCP client

`prepare_publication_upload`, HTTP PUT, `import_publication`, `process_publication`, `list_library_records`, `fetch`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Open the original chart page next to the issue’s interpretation.

**Source files** `api/src/routes/publications.ts`, `api/src/lib/publicationProcessing.ts`, `api/src/lib/pdfWorker.ts`.
