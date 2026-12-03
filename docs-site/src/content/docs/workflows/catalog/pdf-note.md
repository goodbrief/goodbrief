---
title: "Convert a PDF to a note"
description: "Upload the original, run the PDF-to-note conversion, retain the original and save editable note content for later reading/search."
---

Upload the original, run the PDF-to-note conversion, retain the original and save editable note content for later reading/search. This produces a note in the selected collection.

## When it runs

Manual Notes import of a PDF.

## What you can change

Destination folder, import instructions and PDF import model.

## From an MCP client

UI/HTTP PDF-to-note import. `create_note` accepts already converted text. `fetch` retrieves the saved note. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Convert a short test handout and open the original from its new note.

**Source files** `src/components/NotesImporter.tsx`, `api/src/routes/content.ts`, `api/src/lib/featurePrompts.ts`.
