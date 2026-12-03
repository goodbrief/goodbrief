---
title: "Who runs a recurring research workflow?"
description: "Compare native story schedules with external scheduling and idempotent report delivery."
---

For a Friday report, first identify the system responsible for starting work. In n8n a Schedule Trigger runs a published workflow on configured intervals or times, using the workflow or instance time zone. Documentation reviewed 3 December 2026. [n8n Schedule Trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.scheduletrigger/)

In GoodBrief you can save a question, evidence scope and calendar as a native followed story. A run can record that nothing material changed. Another option is to let an external runner do the research and send cited Markdown to an Agent News channel.

Check two failure cases when comparing designs. If the scheduling client closes, identify where the next due run lives. If a delivery response goes missing, check whether replaying the same report identity returns one saved article. [Native workflow](/workflows/catalog/agent-runbook/) · [External report](/workflows/catalog/agent-roundtrip/)
