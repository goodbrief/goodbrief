---
title: "Propose, test and confirm an adapter definition"
sidebar:
  label: Owner-reviewed authoring
description: "Replay a newsletter or crawler proposal on recorded samples, review its result and confirm a version for an owned feed."
---

A proposal holds a candidate definition and its test inputs. You can revise and replay it before creating a version that ingestion can use. The feed binding controls publication. [Feed bindings and publication](/adapters/definitions/#feed-bindings-and-publication)

## Save a proposal and replay it

Use an authenticated owner HTTP session with the prefix `/api/adapter-authoring` and send POST bodies as `application/json`. An MCP connection can perform the same three operations when it has **both** the `articles:read` scope and the `sources` write permission.

| Operation | MCP tool | HTTP route | Input |
| --- | --- | --- | --- |
| Propose | `propose_adapter` | `POST /proposals` | `candidate` (version 1 JSON), `samples`, `baseRevision`. For a new definition, use revision `0` and omit `definitionId`. For an edit, include the owned `definitionId` and its current revision. |
| Test | `test_adapter_proposal` | `POST /test` | `proposalId` from the proposal response. Replay runs offline, including for crawlers. |
| Review | `get_adapter_proposal_result` | `GET /proposals/:id` | Pass `proposalId` to MCP or put the proposal UUID in the HTTP path. |

Supply 1–8 samples in **each** of `samples.positive` and `samples.negative`. Match their `kind` to the candidate. A `newsletter` sample takes `sender` and `subject`, with optional `body`, `receivedAt` and `baseUrl`. A `crawler` sample takes `url` and the recorded response `body`. Optional `samples.now` fixes the clock in epoch milliseconds and defaults to zero. Each body allows 128 KiB. The canonical candidate and combined samples each allow 256 KiB. [Try the car bulletin](/adapters/car-bulletin/#test-the-bulletin-as-a-proposal)

The proposal response contains `proposalId`, `definitionId`, `baseRevision`, `candidateDigest` and `fixtureDigest`. Read the saved candidate and review the replay before confirming. Each sample reports `items`, `rejected`, `warnings`, `fieldErrors`, `outcome` and `passed`. A positive passes with extracted items or the recognized `matchedEmpty` outcome. A negative passes with zero items, zero rejected rows and zero warnings. An envelope mismatch is reported as `unmatched`.

| Fields in the review response | What you can do |
| --- | --- |
| `result: null` | Run the test to obtain a stored report. |
| `result.passed: false` | Inspect the failing samples. Submit a corrected proposal for the same definition and base revision, then replay it. |
| `result.passed: true` | If the proposal is current and unconfirmed, the owner can request a receipt. |
| `superseded: true` | A newer proposal replaced this unconfirmed one. Test and review the newer proposal. |
| `confirmedVersionId` contains a UUID | The proposal has already produced a version. Use its confirmed content for rollback once a later, different version is current. |

## Confirm the reviewed version

1. In a verified owner HTTP session, send `POST /receipts` with the reviewed `proposalId`, `candidateDigest`, `fixtureDigest`, `baseRevision` and `operation: "confirm"`. Copy the digests from the review response. To create a feed binding in the same transaction, include `binding` with the owned `feedId`, `mode` (`shadow` or `active`), `publishMode` (`item` or `issue`) and boolean `includeInSearch`. The feed kind and any declared publication mode must match the definition.
2. The response contains `receipt` and `expiresAt`. Within 15 minutes, send `POST /confirm` with the exact receipt request object as `intent` and the returned `receipt` alongside it. A new proposal or receipt for the definition invalidates its outstanding receipt.
3. Success returns `version` with `id`, `version` and `digest`, plus `bindingId` (null if omitted). The server consumes the receipt, appends the version, applies any binding and records the audit event in one transaction. A stale revision, expired or reused receipt, or conflicting binding returns HTTP 409. Feeds omitted from the confirmation keep their version pins.

To promote a shadow binding, propose the same candidate as an edit with its `definitionId` and current `baseRevision`. Test it, mint a receipt with `binding.mode` set to `active` and the same `feedId`, `publishMode` and `includeInSearch`, then confirm. The binding keeps its ID and moves to the new version. Queued shadow deliveries keep their original version and remain preview-only.

To restore an earlier version, use its originally confirmed proposal and digests, the **current** base revision and `operation: "rollback"`. Request and consume a fresh receipt through the same two routes. Rollback appends the restored content as a new version.

For an owned classifieds feed, a connection with `articles:read` and `sources` can also approve the current, passing proposal with `activate_classifieds_source`. Review the candidate and both digests before calling it. The candidate must declare `view.listing`. [Classifieds tool inputs](/mcp/tools/sources/#activate_classifieds_source)

## Ask the model for a candidate

A verified owner session can send `POST /model` with `samples`, `baseRevision` and optional `definitionId`. This sends the recorded samples to Gemini using the owner's credential. A valid response creates a proposal for the same offline test and owner review. Model generation and both receipt operations are HTTP-only. [Service limits and database setup](https://github.com/goodbrief/goodbrief/blob/main/docs/adapters.md#owner-reviewed-authoring)
