---
title: "Deliver an external research note"
description: "Create an Agent News channel and give the writing client delivery access to your account. An external runner owns the timing."
---

**Before you start.** Sources for channel setup, delivery for append.

1. Create an Agent News channel and give the writing client delivery access to your account. An external runner owns the timing.

2. Send `deliver_content` with the channel ID, a stable `delivery_id`, title and cited Markdown. For example, use one identity per edition date. Include links to the evidence in the body.

3. On a lost response, resend the identical payload. The saved article should retain the same identity. Changed content under that delivery ID produces a conflict.

[Deliver an external research report](/workflows/catalog/agent-news/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/agentNews.ts`.
