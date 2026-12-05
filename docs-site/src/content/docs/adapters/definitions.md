---
title: "How do data-driven adapters process a feed?"
sidebar:
  label: Definitions and ingestion
description: "Follow a pinned definition from a matched email or crawl to an issue, its child records and listing history."
answer: "The declarative adapter engine is experimental. ADAPTER_ENGINE defaults to off. In shadow or on mode, owners can propose and test definitions, confirm a version and bind a feed through the API."
---

## Read a definition

A definition is a JSON object with `schemaVersion: 1`, a `name` and a `kind`. For `newsletter` and `crawler`, it declares four things:

| Member | What the interpreter does |
| --- | --- |
| `match` | Matches newsletter envelope fields such as `senderAddress` or `senderDomain` and optional subject/body literals. A crawler matches a specific HTTPS origin and a path prefix or glob. |
| `extract` | Reads one format: delimited `lines`, a `json` item path with field paths, or `html` with item selectors and columns. Each recognized item starts a record. |
| `fields` | Declares up to 64 names and types: `text`, `enum`, `integer`, `number`, `money`, `date`, `month`, `boolean`, `url`, `textList`, `urlList`. A column, newsletter envelope input, or derivation from earlier fields supplies the value. Invalid required values reject a row. |
| `identity` | Names a tuple of fields for deduplication or a single listing ID scoped to the owner and feed. The latter supports pending and resolved observations. |

A definition can add `publish`, `emptyResult`, `notApplicable`, `diff`, `library`, `view`, `prompts`, a `network` policy and a `resolveLinks` helper. The third kind, `editorialDefaults`, carries prompt data without a matcher or extractor. The validator checks the schema, selectors, field references, helper parameters and types before preview. Preview returns items, identity keys, rejected rows and warnings in memory. [Version 1 schema](https://github.com/goodbrief/goodbrief/blob/main/api/src/adapterEngine/definitionSchema.ts) · [Worked car bulletin](/adapters/car-bulletin/)

## Handle multiple email layouts

For a uniform issue, use `extract.html.items` and `columns`. When a daily digest, featured card and compact card arrange the same fields differently, use `extract.html.layouts` with up to eight named alternatives. Each has columns and an `items` or `start` selector. The engine processes the innermost candidates in document order and chooses the first qualifying layout for each candidate.

A `requiredAnchor` can identify a detail button. A column can read from the item, that anchor or the document. An `all` projection collects a bounded list, for example gallery image URLs. URL fields require allowed origins and paths. With `expectedCount`, a leading integer in the subject is compared to structurally recognized cards **before** field validation. An explicit `emptyResult` marker can recognize a genuine empty issue. Missing HTML and an unrecognized template have distinct outcomes. [Multi-layout definition and replay fixtures](https://github.com/goodbrief/goodbrief/tree/main/api/src/adapterEngine/examples/saved-search-alerts)

A newsletter can use `"notApplicable":{"subject":["Account update"],"body":["Monthly editorial bulletin"]}`. A match in either location within the sender scope takes precedence over listing rules. HTML body markers read sanitized text. Each location takes one to eight case-sensitive literals of up to 128 characters. The worker records the outcome and hands the delivery to the ordinary newsletter handler. Repeated delivery reuses the same article. Unknown templates retain their failure outcome.

Set `extract.expectedCount.zeroIsFailure` to `whenExpected` to retry a bulletin that promises listings and yields zero accepted cards. Choose `whenLinksPresent` to also treat an allowed HTML anchor as evidence. A genuine empty bulletin can still publish when it meets the empty rule. Active runs retry after one and two minutes, with three claims total. Shadow runs record the failure immediately and ordinary delivery continues. [Listing alert with price, area, rooms and city](https://github.com/goodbrief/goodbrief/blob/main/api/src/adapterEngine/examples/listing-alert.definition.json)

## Deployment gate and publication

Set `ADAPTER_ENGINE` on the API. A binding associates an owned feed with a pinned definition version, publication mode and search choice. To create a version and optionally bind a feed, test a proposal and confirm the exact reviewed content in an owner session. [Owner-reviewed authoring](/adapters/authoring/)

To promote a shadow binding, propose the same candidate as an edit with its `definitionId` and current `baseRevision`. Test the edit, mint a receipt with `binding.mode` set to `active` and the same `feedId`, `publishMode` and `includeInSearch`, then confirm. The binding keeps its ID and moves to the new version.

| API setting | What happens to an eligible delivery |
| --- | --- |
| `off` (also unset or empty) | Ordinary mail and crawler processing. The engine collection and worker routes are absent. |
| `shadow` | A bound feed records its preview and counts on success or its error class on failure. Ordinary mail and crawling continue in either case. Unbound feeds use ordinary ingestion. |
| `on` | An active binding publishes. A shadow binding uses the same fail-open behaviour as shadow mode. Unbound feeds use ordinary ingestion. |

With `publish.mode: "items"`, each identity can have its own article. With `"issue"`, one delivery publishes one issue article with a child record per distinct resolved listing in that issue. Each child has the issue’s `article_id`. A recognized empty issue can publish an article with zero children. A later email can have its own child for the same listing. The publication transaction checks the lease and saves records, article and checkpoint together. [Ingestion and replay details](https://github.com/goodbrief/goodbrief/blob/main/docs/adapters.md#opt-in-ingestion)

A field with `"display": false` stays in the stored record and observation. Articles omit it and listing cards cannot reference it. Articles also omit URL fields and URL lists, including `resolveLinks` inputs. Policy URLs in card text or other article fields suppress that text. When the selected title is hidden, the item article uses the definition name. The published article has no outbound link.

## Listing identity and observations

A direct publisher ID can supply `identity.source`. For tracking links, a definition can declare a scalar `listingId` field, use `"source": "resolved.listingId"` with `"scope": ["owner","source"]`, and set `"observationKey": ["source","messageId","cardIndex"]`. The feed, delivery and zero-based card index identify a sighting even while the publisher ID is unknown.

With `resolveLinks` and `resolved.listingId`, the worker sends bounded GETs for the card’s `detailLink` (or `link` when no URL field named `detailLink` is declared). Only a verified canonical ID joins sightings across deliveries. Policy failures stay pending with their original observation key. In active mode, network and rate-limit failures retry after one and two minutes. On the third claim, an unverified card remains an observation without a record. Shadow runs use the same fetch limits and retain the preview and counts without publishing. [Resolver parameters and limits](/adapters/helpers/#resolve-a-listing-link)

Each observation keeps its pinned version and typed snapshot. Redelivery reuses it. `observations` includes unresolved cards and repeated sightings. `latestPerListing` selects a current row per resolved identity, ordered by observed time, card index and observation-key digest to break ties. An older sighting can resolve after a newer one without replacing it. Up to eight fields may declare `filterable: true` for typed filtering and sorting. Money retains amount, currency and optional qualifier. A null amount has no numeric comparison value. Each `adapter_records` row also has an immutable `created_at` set at insert, which record pages use with `id` for stable keyset paging. [Record storage and population reads](https://github.com/goodbrief/goodbrief/blob/main/docs/adapters.md#typed-records-and-listing-observations)

A scalar HTML text column with `preserveBreaks: true` keeps each `<br>` as a newline. The listing alert uses the full address as its subtitle and derives separate street, postcode and locality fields. Its locality contains filter, transaction enum and area, rooms and price ranges use the same typed facts as record search. Qualifier-only money displays the label and has no numeric filter value.

Issue articles keep pending cards in input order with a Pending label and escaped display fields. Repair replaces the entry in the same article with one canonical link. The observation retains its tracking link. Verified resolutions supply a canonical listing URL for the article and listing card. Owner replay repairs pending snapshots with a fresh bounded allowance. A cron can request the same repair by passing `repairRun` and the terminal `generation` to `process-next`.

## Listing view

`view.listing` names a version 1 card layout with a label, title field and optional subtitle, price, image, link and badges. It can declare enum, range, text and time-window filters, a deduplication toggle and summary, grouped-table, time-series, trend or histogram blocks. The host passes coerced records, reader state, clock, time zone and URL policy to `computeListingView`. Filters run before deduplication. Statistics cover all matching records, even if only one page of cards is visible. With the engine in shadow or on, open a newsletter or crawler feed and choose **Listings** in the feed header. The button appears after the reader finds published records for that feed’s listing definition. Registered newsletter views keep their own navigation. [Listing view contract](https://github.com/goodbrief/goodbrief/blob/main/docs/adapters.md#offline-listing-view)

## Routes and connector reads

With the engine in `shadow` or `on`, the normal feed-sync cron can service the queue. A cron-authenticated `POST /api/content/adapter-engine/process-next` processes at most one ready run. An authenticated owner can request replay with `POST /api/content/adapter-engine/runs/:id/reprocess?generation=N` using the terminal run’s generation.

An MCP connection with `articles:read` can discover the `adapter_record` collection with `describe_library`. Use `list_library_records` with `collection: "adapter_record"` and an optional `feed_id` or `article_id` (the issue parent). Page with the returned `next_cursor` as `cursor`, then pass a returned `uri` to `fetch` for the full projection. Global search honors the binding’s search choice. Shadow previews are stored on the run. [MCP library reads](/reference/api-and-records/)

In shadow and on modes, `GET /api/adapter-records/search` searches the signed-in owner's records. Supply literal `q` or up to eight typed `filters` as a JSON query parameter. Scope filters with `binding_id` or `feed_id`. Price, area and rooms accept numeric bounds, and city supports literal `contains` when the definition marks these fields filterable. Results include typed facts and the verified `canonical_url`. Continue with `next_cursor` to page by creation time and record ID. [HTTP search parameters](https://github.com/goodbrief/goodbrief/blob/main/docs/adapters.md#adapter-record-access)

The full standalone router supports the following integration contract when explicitly mounted with a store and `gate: true`.

| HTTP under `/api/adapter-records` | MCP tool with `articles:read` | Inputs |
| --- | --- | --- |
| `GET /` | `list_adapter_records` | Optional `feed_id`, `limit` (1–100, default 25), `cursor`. |
| `GET /search` | `search_adapter_records` | Required `q` for literal title/summary search, plus the same page inputs. |
| `GET /:id` | `fetch_adapter_record` | Record UUID as `id`. |
| `POST /reprocess` | HTTP only | JSON UUIDs `feed_id`, `binding_id`, `request_id`. An accepted request returns 202. |

These three dedicated read tools appear only if the MCP router receives an adapter record service. The public install uses the library tools above.
