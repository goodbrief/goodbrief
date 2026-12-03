---
title: "Run followed-story research"
description: "Gather library evidence, optionally search the web, check coverage and cite collected evidence in the decision."
---

Gather library evidence, optionally search the web, check coverage and cite collected evidence in the decision. Record a quiet check, a failed check or an update. Policy can publish an owned article and admit it to recaps.

## When it runs

Manual Check now, due native schedule or MCP. Start from the saved story policy, linked material and previous research.

## What you can change

Library/web/both, feed/tag filters, preferred sources, criteria, search rounds (1–4), models, material/always publication, visibility, inclusion and cadence.

## From an MCP client

`create_story`, `update_story`, `link_article_to_story`, `run_story`, `list_story_runs`, `list_story_articles`, `fetch`. Reuse the request identity on retry. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Check a test launch twice and open the evidence for the quiet or published outcome.

**Source files** `api/src/lib/storyPolicy.ts`, `api/src/lib/storyResearch.ts`, `api/src/lib/storyEvidence.ts`.
