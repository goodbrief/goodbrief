---
title: "Discuss a story or link an article to its timeline"
description: "Create a discussion without a schedule, link an owned article, ask about stored evidence or save a conversation turn."
---

Create a discussion without a schedule, link an owned article, ask about stored evidence or save a conversation turn. The article-driven suggestion can propose an existing story or a new one. Editing the monitoring plan has a separate review step.

## When it runs

Manual discussion, article action or agent adding its own context.

## What you can change

Question, mode, linked evidence, saved conversation and story-chat model. A reader may later attach a schedule.

## From an MCP client

`list_stories`, `create_story`, `link_article_to_story`, `add_story_chat_message`, `list_library_records`. MCP can append text. In-app generated discussion and article-to-story suggestions have their own routes. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Link a release notice and ask which earlier report it changes.

**Source files** `src/components/AddToStoryDialog.tsx`, `src/components/CreateStoryDialog.tsx`, `src/components/stories/StoryAIChat.tsx`.
