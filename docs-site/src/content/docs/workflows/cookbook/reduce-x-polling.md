---
title: "Compare X retrieval activity"
description: "Inspect get_x_usage, choose cadence and underlying-post limits for one synthetic query, save through source controls and compare observed objects over equal periods."
---

**Before you start.** Article read, source edit and personal X credential.

Inspect `get_x_usage`, choose cadence and underlying-post limits for one synthetic query, save through source controls and compare observed objects over equal periods. Repeated reads count toward usage. A longer polling interval can leave gaps.

**Check the result.** Compare returned posts and news objects over equal periods. Record the cadence alongside each count so repeated reads remain visible.

[Monitor an X News query](/workflows/catalog/x-news/) · [Tool reference](/mcp/tools/)

**Source files** `api/src/lib/xPolicy.ts`, `api/src/lib/xUsage.ts`.
