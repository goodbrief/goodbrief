---
title: "Follow PDF issues from a publication"
description: "Preview issues, follow the source, deduplicate candidates and queue eligible issues."
---

Preview issues, follow the source, deduplicate candidates and queue eligible issues. Discovery and visual analysis have separate clocks. The initial limit defaults to one issue and can rise to ten.

## When it runs

Scheduled discovery, manual or MCP sync. Start with a supported archive preset or PDF RSS/Atom.

## What you can change

Adapter, interval, initial issue count, automatic analysis, publication-specific instructions/model.

## From an MCP client

`preview_publication_source`, `add_feed`, `update_feed`, `sync_feed`, `process_publication`. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Preview an archive and follow only the most recent issue.

**Source files** `api/src/lib/publicationSources.ts`, `api/src/feeds/adapters/publication.ts`, `api/src/routes/publications.ts`.
