# Writing an adapter

GoodBrief loads trusted extensions at build time. The API reads the typed `adapters` array in
`api/src/adapters/registered.ts`. The web client reads its own array in `src/adapters/registered.ts`.
An empty array on either side is supported. Persisted subtype and preference keys are stable strings.
Removing a registration leaves its data available for a later reinstall.

## A deterministic crawler

An API `FeatureAdapter` can contribute a crawler that recognizes a specific URL. Its `read` method
returns a structured snapshot and a function that renders a change report. The shared crawler retains
scheduling, comparison, history, duplicate suppression, ownership and article publication.
The URL matcher also selects the credential requirements for HTTP and MCP writes. Use these handlers
for sources that need no paid fetch provider. Use the existing bounded `safeFetch` for network
access and validate the response before returning a snapshot.

This synthetic adapter demonstrates the contract without a network request.

```ts
import type { FeatureAdapter } from "./types.js";

export const sample: FeatureAdapter = {
  crawler: {
    matches: url => url === "https://example.com/sample",
    schema: { type: "object", properties: { count: { type: "integer" } } },
    async read() {
      const data = { count: 3 };
      return { data, changeHtml: () => `<p>Count: ${data.count}</p>` };
    },
  },
};
```

Add the object to the API registration array. Unmatched URLs continue through the configured
crawler provider. Only interpolate validated values or escaped text into HTML.

## Structured newsletters

Register a unique lowercase `newsletter.subtype`, icon and MCP descriptions. The core webhook verifies
the signature, resolves the owned feed, checks pause state and queues a recognized subtype.
Supply the queue consumer in the adapter. Claim only its work, fence concurrent retries, persist
progress and deduplicate publication. The generic newsletter path remains available for unknown subtypes.
Registered subtypes are excluded from chronological UI search and story clustering.

`contentRoutes` and `storyRoutes` mount on their respective Hono routers. Attach the provided
`requireAuth` or `requireCron` middleware to each route. Resolve user identity from authenticated
context, check child and parent ownership, parameterize SQL and bound requests. Treat email and extracted
text as untrusted. A `library` contribution provides a fixed MCP projection, required scopes,
parent ownership guards and indexed search columns. Test its list, search and fetch paths with
cross-owner records. Never register an arbitrary caller-selected table or SQL fragment.

## Web client

A `UiAdapter` can register a `NewsletterView` with the same subtype, a sidebar key and icon,
a creation dialog, a feed view, catalog text and prompt metadata. Components can use
`React.lazy`. Fetch owned data through the existing typed API helpers. The registry drives
navigation, filter visibility, settings defaults and onboarding. The core newsletter manager
continues to list ordinary feeds and saved feeds whose extension has been removed.

## Installation defaults

Optional `tickers` provide an initial watchlist. A legacy recap registration supplies a prompt
and presentation defaults for an existing recap ID. An adapter can add a recap instruction
for matching source articles. The optional `suppliedPhotos` setting selects a recap section
whose Agent News articles contribute validated photographs already present in their reports. Per-user preferences and schedules take precedence over defaults.
Keep API and client registrations aligned where both surfaces expose the same preference.

## Declarative definitions (preview)

Version 1 definitions run offline on recorded input. Ingestion still uses the build-time registries.
The [JSON Schema](../api/src/adapterEngine/definitionSchema.ts) and
[classifieds definition](../api/src/adapterEngine/examples/classifieds.definition.json) describe the format.

Import `validateDefinition` and `runDefinitionPreview` from `api/src/adapterEngine/index.ts`.
Validation errors identify the field by JSON pointer. Newsletter matchers combine a bare sender
address or domain with case-sensitive literal text. Crawler matchers combine an exact HTTPS origin
with a segment-bounded path prefix or a glob where each `*` matches one nonempty segment.

Declare up to 64 typed fields, their extraction columns, and the identity fields. HTML extraction
supports tags, classes, IDs, attribute equality, child and descendant steps and numeric `:nth-of-type(n)`.
JSON paths support named properties and item-array expansion with `[*]`. Plain text supports
delimited rows and literal column prefixes. Definitions can also carry presentation and prompt data.

`runDefinitionPreview(definition, input, deps)` returns in-memory items, rejected rows, SHA-256
identity keys and warnings. Missing or invalid required fields and identity fields reject the row.
A duplicate updates the item at its original position. Escape extracted text when rendering it.

URL fields require an allowed origin and path, including for the base of a relative link.
`safeFetchOptions(network, destination)` admits one GET hop with manual redirects. Preview
performs no network I/O. A future caller must check each redirect, enforce run, owner and
destination budgets, and use `safeFetch` for public-address checks and pinned DNS.

### Built-in helpers

A helper reference has the form `{"helper":"median","params":{"field":"price","variant":"upper"}}`.
Schema version 1 selects version 1 of each built-in. Names, parameters and field references are checked
before preview, even on empty input. Each field takes either one extraction column or a `derive`
reference to earlier fields. The derived value goes through the field's ordinary coercion.
`extract.validate` rejects rows with a reason. `extract.select` filters or deduplicates the
remaining rows in step order, before identity deduplication.

| Helpers | Behaviour |
| --- | --- |
| `ratio`, `normalizeText`, `mapLabel` | Divide two numeric fields and round, floor or ceil. Missing or zero operands give null. Normalize text to NFC, collapse whitespace, trim and lowercase. Map an exact label with up to 1,000 unique `{from,to}` entries. |
| `dedupByFields` | Keep the earliest or latest row for a tuple of fields. Use the fallback date when the primary date is invalid or absent. Valid dates win over missing dates and ties keep the first row. Incomplete keys stay separate. Order by first key appearance or date ascending/descending, with undated rows last. |
| `plausibleRange`, `inTimeWindow` | Test numeric bounds with inclusive or exclusive endpoints. Accept all dates or the last 3, 6, 12 or 24 calendar months, including both endpoints. Rolling windows use a single injected clock instant and UTC month arithmetic. |
| `groupByPeriod`, `groupByField`, `minGroupSize` | Group dates by day, Monday-start week or month in an IANA time zone. Sort chronologically and optionally drop the first observed period. Month keys use YYYY-MM or YY-MM. Day and week keys include the day. Field groups sort by label. Both group types support a minimum row count. |
| `median`, `mean`, `min`, `max`, `count` | Compute a scalar on rows or a series of `{key,value}` points on groups. Numeric helpers use number or integer fields and skip missing values. Empty numeric samples give null. Median accepts lower, upper or mean of the middle pair. Mean optionally rounds, floors or ceils. Count counts rows. |
| `percentileClip`, `histogram`, `trendDirection` | Keep rows inside inclusive sorted percentile bounds at floor(n × p), capped at the last index. Count occupied floor buckets using a fixed size or the first supplied nice step at least as large as the span divided by ten (largest step if needed). Compare a series' first and last values for up, down or flat. Empty series or missing endpoints give null. |

Each entry in `view.statistics` names a pipeline of up to 16 helper references. Each pipeline starts
with the preview's identity-deduplicated items. For example, this produces monthly median prices.

```json
{
  "name": "monthlyPrices",
  "pipeline": [
    {"helper":"groupByPeriod","params":{"dateField":"listed","period":"month","zone":"UTC"}},
    {"helper":"median","params":{"field":"price","variant":"upper"}}
  ]
}
```

The optional `statistics` member of the preview result holds each pipeline's output by name.
A definition can request up to 16 statistics on at most 500 items. Date helpers accept calendar
dates and ISO timestamps with an explicit offset. A calendar date keeps its day when grouped in
any zone. A null derivation follows the ordinary missing-field rules.

### Verified links

A definition can opt in with a top-level `resolveLinks` reference. Preview validates it offline.
For example, `{"helper":"resolveRedirects","params":{"allowedHosts":["example.com"],"forbiddenPathPatterns":["unsubscribe","/account/*/delete"],"canonical":{"origin":"https://example.com","path":"/item/{id}"}}}`
matches a final path with one 1–64 character ASCII letter, digit or hyphen ID. The canonical URL drops
the query and fragment. Forbidden literals match anywhere in the path, ignoring case. Globs match
the whole path, with each `*` matching one nonempty segment.

Pass all links for one run to `resolveLinks(links, params, deps)`. Supply the owned definition’s
network policy, authenticated owner and definition IDs, and a limiter that atomically checks owner,
definition and destination quotas. Results follow input order and share a cache and request budget.
Every hop uses HEAD by default, or explicit GET with an 8 KiB body cap. The lower network limits apply.
`maxHops` limits redirects followed after the initial request. The result’s `hops` counts Location
headers encountered. At the limit, `acceptFinalLocationAtLimit: true` can verify the last Location
from its canonical match and public DNS alone. Its reason is `canonical-location`. A fetched 2xx returns `ok` after any required canonical match.
