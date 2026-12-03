---
title: "Deliver and read a written edition"
description: "Render the saved text and numbered sources, available galleries and selected daily context."
---

Render the saved text and numbered sources, available galleries and selected daily context. Send per-edition email when enabled. Open a reference, return to the edition and set its read state independently of its articles.

## When it runs

Successful recap generation or reader opens What’s New/email.

## What you can change

Mail per edition, applicable source/gallery rules, layout preferences, explicit read/unread and optional audio from the saved edition.

## From an MCP client

`update_user_settings`, `list_recaps`, `fetch`, `set_recap_read`. Email follows generation and its delivery settings. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Mark a test edition read and confirm its linked unread article still appears.

**Source files** `src/components/WhatsNew.tsx`, `api/src/routes/digests.ts`, `api/src/lib/recapImages.ts`.
