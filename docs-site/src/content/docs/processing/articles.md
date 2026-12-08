---
title: "What can I recover or analyze from a saved article?"
description: "Inspect retained text and provenance, recover an excerpt and save a qualified fact-check."
---

Open the saved article and look at how its content was obtained. If only an excerpt is available, refresh the original text first. Optional generated fallback can produce a labeled account when extraction fails. Verify a quotation against the actual source before recording it as a quotation.

Use article chat to explore the text or request a fact-check with an appropriate personal route. Third-party article and transcript context is passed as fenced user-role data separate from assistant instructions, and generated fallback summary and fact-check HTML passes through strict mode of the shared server sanitizer before storage or return. Save a qualified conclusion and its evidence as an article note when you want to retain it with the item. A chat passage remains conversation evidence.

For recent reporting on the same event, Top Stories can group coverage and open its constituent articles. Use library search for older material. [Recover an excerpt](/workflows/cookbook/native-first/) · [Save a fact-check note](/workflows/cookbook/claim-note/)

**Implementation** `api/src/lib/articleExtract.ts`, `api/src/routes/articles.ts`, `api/src/lib/storyClusters.ts`, `api/src/lib/promptFence.ts`, `api/src/lib/emailHtml.ts`.
