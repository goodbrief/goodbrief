---
title: "Follow a product launch"
description: "Create a library-only story for a test release. Choose a material-change rule such as publication of a stable version."
---

**Before you start.** Story edit and AI actions for proposal/run or an automatic schedule, story read for activity.

1. Create a library-only story for a test release. Choose a material-change rule such as publication of a stable version.

2. Review the evidence scope and proposed plan. `propose_story_edit` returns a proposal. Apply your chosen edits with `update_story` and its expected version.

3. Call `run_story` with a fresh request ID for this check. Read `list_story_runs` for the decision and cited evidence. A completed quiet check is a valid outcome.

[Run followed-story research](/workflows/catalog/story-run/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/storyChatControl.ts`, `api/src/lib/storyPolicy.ts`.
