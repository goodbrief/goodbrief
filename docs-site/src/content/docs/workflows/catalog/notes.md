---
title: "Create or import research notes"
description: "Create a Notes collection, write or import notes, organize in folders and retain supported attachments."
---

Create a Notes collection, write or import notes, organize in folders and retain supported attachments. Notes have their own article records. Annotations attach to an existing article.

## When it runs

Manual note, text/Markdown/DOCX/ZIP import or agent write.

## What you can change

Folder, title, HTML or imported text, attached files, tags and optional recap participation.

## From an MCP client

`create_notes_source`, `create_note`, `update_note`, `rename_note_folder`, `set_article_tag`. Use the UI for file-based bulk conversion. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Import a test notebook, move one note and reopen its attachment.

**Source files** `src/components/NotesImporter.tsx`, `src/components/NoteEditor.tsx`, `api/src/routes/content.ts`.
