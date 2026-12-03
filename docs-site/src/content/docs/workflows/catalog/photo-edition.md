---
title: "Follow a captioned weekly photo edition"
description: "Filter incoming items for matching editions, fetch the captioned gallery and retain the photos for eligible recaps and email."
---

Filter incoming items for matching editions, fetch the captioned gallery and retain the photos for eligible recaps and email.

## When it runs

Select the weekly gallery preset. Ordinary RSS sync checks the supported feed.

## What you can change

Preset enablement on the matching source, inclusion and presentation under the supported gallery rules.

## From an MCP client

`add_feed`, `update_feed`, `sync_feed`, `fetch`. Use the picker for the preset’s required source configuration. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Compare a weekly edition’s captions in the reader and in its briefing.

**Source files** `src/components/AddFeedDialog.tsx`, `src/components/FeedAdvancedSettings.tsx`, `api/src/feeds/adapters/rss.ts`.
