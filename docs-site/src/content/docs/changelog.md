---
title: "GoodBrief changelog"
description: "Selected public-facing changes to client connectivity, local setup and workflow recovery."
---

## December 2026

- Web app HTML and Markdown rendering now uses a hardened shared sanitizer that strips `<style>`, form controls, `<svg>`/`<math>`, embedded frames, hidden elements, and invisible Unicode characters, restricts link and image schemes with `noopener noreferrer` and `no-referrer` policies, discloses mismatched URL link text, and blocks auto-loading arbitrary remote images in AI-generated Markdown, notes, and Agent News reports. [Agent News](/sources/agent-news/) · [Security](/security/)
- MCP recap writes that change prompts, models, schedules, delivery or revision state now require the `ai_actions` write permission alongside `settings`: `set_recap_module_prompt` and `rollback_recap_revision` always require both grants, `create_recap_edition` and `update_recap_edition` require `ai_actions` when `model`, `schedule`, `enabled`, `email_enabled` or `period_mode` is supplied, and `create_recap_module` and `update_recap_module` require `ai_actions` when `prompt_snippet` or `custom_ref.declarative.prompt_snippet` (including `null`) is supplied. Non-AI recap writes remain on `settings` alone. [MCP permissions](/mcp/scopes/) · [Recap configuration tools](/mcp/recap-tools/)
- Authenticated MCP `tools/call` requests now enforce a shared per-user rolling 60-second rate limit across instances (120 total tool calls/minute and 30 write or AI tool calls/minute), returning HTTP `429` with `Retry-After` and JSON-RPC error `-32029` without executing the tool or extending the window. [MCP overview](/mcp/) · [MCP troubleshooting](/mcp/troubleshooting/)
- Article and story AI chat now keep third-party articles, transcripts, and prior summaries out of the system prompt in fenced user-role data blocks alongside a shared untrusted-content rule (`api/src/lib/promptFence.ts`), and stored crawler change reports, fallback article summaries, and fact-check HTML pass through strict mode of the shared server sanitizer (`sanitizeEmailHtml`) before storage or return. [Analyze saved articles](/processing/articles/) · [Change trackers](/sources/change-trackers/)
- MCP tool results that carry third-party or generated library content now include top-level `content_trust` and `content_safety` markers alongside shared untrusted-content warnings in tool descriptions and the OAuth consent dialog; `preview_recap_edition` now enforces `articles:read` (and `recaps:read` for prior-recap deduplication) with feed-title redaction, and `delete_recap_edition`/`delete_recap_module` declare `destructiveHint`. [MCP permissions](/mcp/scopes/) · [MCP tools](/mcp/tools/)
- Story research validation now checks inline links, reference-style definitions, autolinks, and bare URLs against verified evidence and rejects raw HTML tags; metric grounding-redirect resolution shares the strict redirect check; PDF-to-note import strips model-emitted attachment control comments and bounds downloads to 25 MB; and podcast summarization, publication PDF chunking, digest audio narration, and interactive chat/fact-check/suggestion inputs enforce bounded limits. [Story citations](/decisions/story-citations/) · [Podcasts and videos](/processing/media/) · [Publications](/sources/publications/) · [Podcast feed](/delivery/podcast-feed/)
- Feed parsing and article ingestion now validate item links as `http(s)` URLs, strip hidden HTML elements and invisible Unicode before storage and model input, and sanitize newsletter archive HTML returned through MCP. [RSS and newsletters](/sources/rss-and-newsletters/)
- Episode brief and recap HTML emails now share one escaping markdown renderer that treats raw HTML as inert text, restricts links to validated `http:`/`https:` URLs, omits markdown images, and limits `POST /api/digests/youtube-recap` to YouTube episodes. Weather email cells, credential alert emails, and crawler error cards also use the shared HTML escaper. [Publish a YouTube Episode Brief](/workflows/catalog/video-brief/) · [Security](/security/)
- The general preferences endpoint (`PATCH /api/auth/preferences`) now ignores unknown top-level settings keys, and the retired `recaps` and `recap_extras` settings keys are no longer accepted. [Settings mapping](/mcp/settings-mapping/)
- New accounts receive the default morning and evening recap editions automatically; the legacy recap import endpoint, migration command, and build-time adapter `recapRules`, `suppliedPhotos`, and UI `legacyRecap` hooks are removed. [Recap customization](/personalization/recap-customization/) · [Adapter reference](/adapters/reference/)
- Self-hosters can verify and migrate saved provider credentials with `dist/scripts/migrateProviderKeys.js` before enabling `REQUIRE_ENCRYPTED_PROVIDER_KEYS=true`. [Installation settings](/self-host/install-config/)
- Reviewed security updates in the root and API lockfiles include react-router 7.18.5 and fast-xml-parser 5.12.1. [Security](/security/)

- Operators can add an enterprise-interest form to the landing page: set `ENTERPRISE_INTEREST_EMAIL` and the existing mail key, and each submission is emailed to that address. [Mail setup](/self-host/first-admin-and-mail/)
- Self-hosters can build from a pinned public commit and follow the Google Cloud installation and verification steps. [Install guide](/self-host/install-guide/) · [Agent prompt](/self-host/install-prompt/)
- The experimental adapter engine can publish a newsletter issue with typed child records and retain observations across issues. Feed owners choose shadow or active mode per binding. [Definitions and ingestion](/adapters/definitions/)

- MCP authorization responses identify the issuer with `iss`. The server accepts VS Code and Gemini CLI redirect forms, including the documented loopback paths. [Client guides](/mcp/connect/)
- OAuth and MCP discovery use the configured application and API origins. Local development and database test fixtures share the PostgreSQL baseline in `tools/dev/schema.sql`. [Local development](/self-host/local/)

## November 2026

- Recap recovery retains paid-step progress and distinguishes an uncertain provider outcome from a safe retry. [Recap recovery](/operations/recap-recovery/)
- Settings, notifications and usage gained a separate read grant for MCP connections. [Connection permissions](/mcp/scopes/)

Entries describe the source distribution. Check a particular installation’s discovery response and available tools when connecting a client.
