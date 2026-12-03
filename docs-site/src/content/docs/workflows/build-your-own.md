---
title: "How do I build a workflow in the reader or over MCP?"
description: "Configure a Friday release edition and verify the source, selected settings and next due slot."
answer: "Choose a source, a selection rule and an output, then test one run before relying on its calendar. The reader and an authorized MCP client configure the same native workflow."
---

| Step | In the reader | Through MCP |
| --- | --- | --- |
| Select evidence | Preview and follow a release feed. | Use `add_feed`, `sync_feed` and `list_articles` with its feed ID. |
| Set the rule | Enable the source for recaps. Create a Friday topic edition and write the question it should answer. | Use `update_feed`. Read the saved settings and `update_user_settings` schema before changing the edition. Preserve the other entries in replacement lists. |
| Test | Choose the edition’s test action. Review the mail option first. | Request a test using `generate_recap` for the saved edition. Use `get_recap_status` to follow its progress. |
| Verify | Open the saved test, its references and the next scheduled time. | Use `list_recaps`, `fetch` and the returned slot state. |

A settings read needs separate consent. Editing settings that control paid work also needs AI actions. [Permissions](/mcp/scopes/) · [Weekly edition recipe](/workflows/cookbook/weekly-topic-brief/)

**Source files** `api/src/lib/mcpControlSchema.ts`, `api/src/lib/mcpControlTools.ts`, `api/src/routes/digests.ts`.
