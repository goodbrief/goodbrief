---
title: "Receive a newsletter"
description: "Create the source, subscribe at the publisher, receive the verified webhook, match the recipient and save the message and readable article."
---

Create the source, subscribe at the publisher, receive the verified webhook, match the recipient and save the message and readable article. Eligible mail can enter a recap.

## When it runs

Event. An inbound message reaches an address assigned to a newsletter source.

## What you can change

Title, category, publisher subscriptions, visibility and recap focus.

## From an MCP client

`create_newsletter_source`, `update_feed`, `list_articles`, `fetch`. Publisher signup happens outside GoodBrief. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Send a synthetic issue to a test intake and find it by subject.

To turn individual listings in an issue into articles, follow the [classifieds adapter tutorial](/adapters/classifieds/).

**Source files** `api/src/routes/content.ts`, `src/components/AddNewsletter.tsx`, `api/src/lib/htmlPreview.ts`.
