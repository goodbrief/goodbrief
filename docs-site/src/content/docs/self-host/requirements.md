---
title: "Can I self-host GoodBrief today?"
description: "Self-hosting is planned, with Docker Compose first and Render later. See what a complete installation needs."
answer: "Self-hosting is planned. Docker Compose is the first target, with a Render profile later. The hosted app remains invite-only."
---

| Responsibility | What the application expects |
| --- | --- |
| Reader and API | A browser frontend and reachable typed API with configured application and API origins. |
| Identity and records | Verified identity, approval enforcement and PostgreSQL initialized from `tools/dev/schema.sql`. |
| Files | Private object storage for originals and generated media, plus bounded PDF processing. |
| Execution | Scheduled dispatch and background processing for sources, editions and research. |
| Optional integrations | Personal provider credentials for model work and supported retrieval. Mail and speech require their own integrations. |

The [local development profile](/self-host/local/) exercises a smaller set of operations. A distributable installation still needs a reproducible first boot and verification of the optional services a reader intends to use.
