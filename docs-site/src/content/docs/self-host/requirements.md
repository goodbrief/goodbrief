---
title: "Can I run GoodBrief myself?"
description: "Requirements for installing the reader, API, workers and database in your own Google Cloud project."
answer: "Follow the Google Cloud install guide from a pinned public checkout. You can run it yourself or use the coding-agent prompt."
---

GoodBrief targets Google Cloud only. Anyone who wants another cloud can fork it and port it themselves under the MIT license. Other clouds are not supported.

See [how GoodBrief is built on Google Cloud](/self-host/architecture/) for the services behind these requirements and the paths requests and files take between them.

| Responsibility | What the application expects |
| --- | --- |
| Reader and API | A browser frontend and reachable typed API with configured application and API origins. |
| Identity and records | Verified identity, approval enforcement and PostgreSQL initialized from `tools/dev/schema.sql`. |
| Files | Private object storage for originals and generated media, plus bounded PDF processing. |
| Execution | Scheduled dispatch and background processing for sources, editions and research. |
| Optional integrations | Personal provider credentials for model work and supported retrieval. Mail and speech require their own integrations. |

The [local development profile](/self-host/local/) exercises a smaller set of operations. For a full installation, start with the [Google Cloud install guide](/self-host/install-guide/) or [ready-to-paste install prompt](/self-host/install-prompt/).
