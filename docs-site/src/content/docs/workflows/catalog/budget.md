---
title: "Configure and audit provider usage"
description: "Choose personal routes, check capability, apply caps and permitted fallback on eligible failures, then inspect usage and notifications."
---

Choose personal routes, check capability, apply caps and permitted fallback on eligible failures, then inspect usage and notifications. Native video, grounding, transcription and speech have distinct requirements.

## When it runs

Settings change before a run, daily allowance checks during processing and on-demand inspection afterward.

## What you can change

Feature models, prompts, provider-specific daily call/token caps and fallback settings. Keys are entered through account setup.

## From an MCP client

`get_user_settings`, `update_user_settings`, `list_library_records`, `list_user_notifications`. `get_x_usage` measures requests/objects separately from model usage. See the [tool reference](/mcp/tools/) for arguments and permissions.

## Try it

Set a small test budget, run one approved summary and check its usage record.

**Source files** `api/src/lib/llmUsage.ts`, `api/src/lib/llmCredentials.ts`, `api/src/lib/aiModels.ts`.
