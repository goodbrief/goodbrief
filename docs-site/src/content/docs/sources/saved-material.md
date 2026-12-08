---
title: "Where should I put a saved page, annotation or file?"
description: "Choose a bookmark, article annotation, standalone note or attachment based on how you want to retrieve it."
---

Save a URL when the upstream page is the item you want to retain. Review imported bookmark collections before enabling them for briefings. Keep an annotation on the article when it explains a particular claim. Create a separate note in a Notes folder when the text should have its own title and record.

Attach a file when its original bytes or page location matter. Search can find indexed text inside supported attachments. A PDF-to-note conversion accepts PDFs up to 25 MB, strips any attachment control comments from converted markdown so the app-written trailing attachment metadata stays authoritative, produces editable note content, and keeps the original, while publication analysis creates a structured issue brief.

Notes and bookmarks start excluded from normal recap inputs. Review both source-type and per-feed settings before expecting their content in an edition. [Make a notes folder](/workflows/cookbook/notes-folder/) · [Document search](/processing/documents/)

**Implementation** `src/components/BookmarkImporter.tsx`, `src/components/NotesImporter.tsx`, `api/src/lib/articleAttachments.ts`.
