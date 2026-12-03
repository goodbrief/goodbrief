---
title: "Draft and approve a story monitoring plan"
description: "Draft instructions and material-change criteria, review actual evidence permissions and calendar, then save the versioned configuration."
---

Draft instructions and material-change criteria, review actual evidence permissions and calendar, then save the versioned configuration. A suggestion alone has no scheduling effect.

## When it runs

Guided creation, edit chat, form or MCP. Begin with a monitoring question or existing story.

## What you can change

Narrative/chat/data workspace, prompt, preferred sources, feed/tag scope, search and report models, conditions, publication and expiry.

## From an MCP client

`create_story`, `propose_story_edit`, `update_story`. The proposal tool edits existing stories. Use expected_version when applying reviewed changes. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Draft a weekly release check, change the suggested sources and approve it.

**Source files** `src/components/stories/StorySetupChat.tsx`, `api/src/lib/storyChatControl.ts`, `api/src/lib/storyService.ts`.
