---
title: "Build a weekly topic edition"
description: "Follow a release feed and enable it for recaps. Connect a personal model that supports the writing step."
---

**Before you start.** Capable personal model. MCP settings edits need settings plus AI actions.

1. Follow a release feed and enable it for recaps. Connect a personal model that supports the writing step.

2. In recap settings create a recurring edition called Release review. Select Friday and a local briefing hour, then enter a question such as “Which changes require a reader to act?” Set mail delivery deliberately because a test may send labeled mail.

3. Run a test, open its source references and inspect the saved input details. In `get_recap_status` check the next scheduled slot separately. A test edition leaves that calendar commitment open.

[Schedule a weekly or custom recurring briefing](/workflows/catalog/recurring-topic/) · [Tool reference](/mcp/tools/)

**Source files** `src/components/AISettings.tsx`, `api/src/lib/recapStatus.ts`.
