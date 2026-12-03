---
title: "Verify a quiet monitoring run"
description: "Set a material-change criterion on a library-only test story."
---

**Before you start.** Stories + AI actions for `run_story`, story read for `list_story_runs`.

Set a material-change criterion on a library-only test story. Run it twice with distinct request identities for the two intended checks. Read each decision and its gathered evidence.

**Check the result.** Open the run history. A quiet decision should remain inspectable even when no new article was published.

[Run followed-story research](/workflows/catalog/story-run/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/storyResearch.ts`.
