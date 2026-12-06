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
a creation dialog, a feed view and prompt metadata. Components can use
`React.lazy`. Fetch owned data through the existing typed API helpers. The registry drives
navigation, filter visibility, settings defaults and onboarding. The core newsletter manager
continues to list ordinary feeds and saved feeds whose extension has been removed.

## Installation defaults

Optional `tickers` provide an initial watchlist. A legacy recap registration supplies a prompt
and presentation defaults for an existing recap ID. An adapter can add a recap instruction
for matching source articles. The optional `suppliedPhotos` setting selects a recap section
whose Agent News articles contribute validated photographs already present in their reports. Per-user preferences and schedules take precedence over defaults.
Keep API and client registrations aligned where both surfaces expose the same preference.

## Declarative definitions

The experimental engine supports [owner-reviewed authoring](#owner-reviewed-authoring) through HTTP and MCP. See the [worked car bulletin](../docs-site/src/content/docs/adapters/car-bulletin.md) and [helper reference](../docs-site/src/content/docs/adapters/helpers.md).

Version 1 definitions support offline preview on recorded input and opt-in ingestion on bound feeds.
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
performs no network I/O. The ingestion worker checks each redirect, debits the request budgets and uses `safeFetch`
for public-address checks and pinned DNS.

### Adapter record access

The record handlers require an `AdapterRecordStore`. When wiring a store, call
`mountAdapterRecordRoutes(app, { store, requireAuth })` before mounting the MCP router.
The public app mounts the PostgreSQL search and listing handlers.
The full router and its dedicated MCP tools remain an integration contract.

Under `/api/adapter-records`, GET the collection, `/search?q=...`, or `/:id`.
List and search accept `feed_id`, `limit` (default 25) and `cursor`. List pages have at most
100 records, HTTP search pages at most 500. Pass the returned `next_cursor` with the same
filters. Literal search uses `view.listing.searchFields`, then `view.searchFields`,
then title and description for older definitions.
Each record exposes its ID, feed ID, binding ID, creation time, title and summary as JSON.
The MCP tools `list_adapter_records`, `search_adapter_records` and `fetch_adapter_record`
use the same service and require `articles:read`. Render record strings as untrusted text.

The mounted HTTP search accepts a literal `q` (up to 256 characters) or typed filters.
Pass `feed_id` or `binding_id` for filters. Encode `filters` as a JSON array in the
query string, for example
`[{"field":"price","op":"lte","value":1200},{"field":"city","op":"contains","value":"Port"}]`.
Up to eight filters are ANDed. Numeric and money fields accept numeric `eq`, `lt`, `lte`,
`gt` and `gte` bounds in the declared unit or currency. Text and enum fields accept
exact `eq`, membership `in` (a list of up to 32 strings) and case-insensitive literal `contains`. Only pinned, filterable fields
qualify. The reply adds scalar filterable facts in `fields` (including typed money) and
a nullable `canonical_url`. `total_count` covers all matches before the cursor. Optional
`since` (inclusive) and `until` (exclusive) bound observation time. Ordering defaults to
immutable creation time with ID as tie breaker. Set `sort=observed_at` for newest event
first. Cursors are scoped to the owner and query.

In the full router, POST `/reprocess` with JSON UUID fields `feed_id`, `binding_id` and `request_id`.
An accepted request returns HTTP 202. Reuse the request ID for retries against the same
owned binding. Reusing it for another owned target returns 409. Inaccessible targets return 404.

### Built-in helpers

A helper reference has the form `{"helper":"median","params":{"field":"price","variant":"upper"}}`.
Schema version 1 selects version 1 of each built-in. Names, parameters and field references are checked
before preview, even on empty input. Each field takes an extraction column, an envelope input or a `derive`
reference to earlier fields. The derived value goes through the field's ordinary coercion.
`extract.validate` rejects rows with a reason. `extract.select` filters or deduplicates the
remaining rows in step order, before identity deduplication.

| Helpers | Behaviour |
| --- | --- |
| `ratio`, `normalizeText`, `mapLabel` | Divide two numeric fields and round, floor or ceil. Missing operands or a zero denominator give null. See the zero-numerator option below. Normalize text to NFC, collapse whitespace, trim and lowercase. Map an exact label with up to 1,000 unique `{from,to}` entries. |
| `dedupByFields` | Keep the earliest or latest row for a tuple of fields. Use the fallback date when the primary date is invalid or absent. Valid dates win over missing dates and ties keep the first row. Incomplete keys stay separate. Order by first key appearance or date ascending/descending, with undated rows last. |
| `plausibleRange`, `inTimeWindow` | Test numeric bounds with inclusive or exclusive endpoints. Accept all dates or the last 3, 6, 12 or 24 calendar months, including both endpoints. Rolling windows use a single injected clock instant and UTC month arithmetic. |
| `groupByPeriod`, `groupByField`, `minGroupSize` | Group dates by day, Monday-start week or month in an IANA time zone. Sort chronologically and optionally drop the first observed period. Month keys use YYYY-MM or YY-MM. Day and week keys include the day. Field groups sort by label. Both group types support a minimum row count. |
| `median`, `mean`, `min`, `max`, `count` | Compute a scalar on rows or a series of `{key,value}` points on groups. Numeric helpers use number or integer fields and skip missing values. Empty numeric samples give null. Median accepts lower, upper or mean of the middle pair. Mean optionally rounds, floors or ceils. Count counts rows. |
| `percentileClip`, `histogram`, `trendDirection` | Keep rows inside inclusive sorted percentile bounds at floor(n × p), capped at the last index. Count occupied floor buckets using a fixed size or the first supplied nice step at least as large as the span divided by ten (largest step if needed). Compare a series' first and last values for up, down or flat. Empty series or missing endpoints give null. |

Each entry in `view.statistics` names a pipeline of up to 16 helper references. By default each pipeline starts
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

For a query-based listing ID, use `resolveRedirects` with params such as
`{"source":{"origin":"https://click.news.example.com","path":"/open"},"maxRedirects":1,"target":{"origin":"https://listings.example.com","path":"/listing"},"key":{"queryParam":"item","format":"digits","cardinality":"one"},"canonicalQuery":["item"]}`.
Both endpoints match exact origins and literal paths within the network policy. One manual HEAD (or explicit GET)
reads the source redirect. The target receives a rate-limited public DNS check only. Success returns `listingId`
and `canonicalUrl`. The key must occur once and contain 1–64 ASCII digits or, for `alnum`, letters and digits.
The canonical URL retains only the listed query names in policy order, including the key, and drops the fragment.

For an embedded destination, set `resolveLinks.params.embeddedDestination` to an exact
tracker `origin` and a literal `pathPrefix` ending in a slash. The first segment after the
prefix is a percent-encoded absolute HTTPS URL. The worker decodes it once and checks
the destination against the origin, prefix and forbidden-path rules. A match against
`canonical.path` or one of up to eight `canonical.paths` verifies the identity locally.
Only the canonical origin and path are retained as the link. Offline verification charges
the scoped destination quota and makes zero DNS or HTTP requests. Other allowed destinations
start the usual public-address-checked GET chain at the decoded URL.

### Offline listing view

A version 1 definition may also declare `view.listing`. Its own `version: 1`,
`label` and `card.title` are required. Card slots reference declared fields.
Title and subtitle take text or enum fields, price takes a numeric or money
field, and link and image take URL fields. The listing alert example binds a locality
contains filter, transaction enum and numeric ranges for area, rooms and price. Its Swiss
money grammar accepts grouped amounts and whole-currency suffixes such as `CHF 1’250.–`.
A qualifier-only price displays its label and falls outside amount ranges. Area labels use
m², m2 or qm. Room labels use literal unit words and accept decimal or half-room notation. Up to eight fields can supply badges.
The optional icon is `list`, `tag` or `grid`.

The card price slot groups typed amounts using a fixed `de-CH` locale and the
typographic apostrophe. The same definition renders consistently in the API and
offline preview. CHF precedes the amount (`CHF 2’300’000`), other currency codes
follow it, and qualifiers keep their original wording. Numeric prices have no
currency label. A text badge containing a quantity such as `156 m2` or `85m^2`
renders with a space and `m²`. Bind the area **label** to the badge to carry its
unit. For example, use `"price": "price", "badges": ["transaction", "roomsLabel", "areaLabel"]`
inside `view.listing.card`. The stored fields and MCP projections retain their
original representations. A subtitle used as the input to a declared `monthYear`
field displays as `MM/YYYY` when that parser accepts it. Other subtitles keep their text.

```json
{
  "version": 1,
  "label": "Classifieds",
  "icon": "tag",
  "card": { "title": "title", "badges": ["key"] },
  "filters": [
    { "kind": "contains", "name": "search", "label": "Title",
      "step": { "helper": "normalizeText", "params": { "field": "title" } } }
  ],
  "statistics": [
    { "kind": "summary", "label": "Summary",
      "measures": [{ "label": "Listings", "step": { "helper": "count", "params": {} } }] }
  ]
}
```

Filters have unique names. An enum select uses `groupByField` on an enum field.
An inclusive numeric range uses `plausibleRange` with the field in the definition
and either or both bounds in reader state. Text search uses normalized literal
containment. A time window uses `inTimeWindow` with its configured default.
An optional dedup toggle supplies a label, a `dedupByFields` step and an optional
`defaultEnabled` flag. Filters run before deduplication so a matching earlier
edition remains visible. Enum options come from the full input.

Set `view.listing.dedup.fallbackKey` to an optional second tuple, for example
`[{"helper":"normalizeText","params":{"field":"title"}}, "edition", "quantity"]`.
Rows join when either complete tuple matches, including through intermediate
rows. An absent, null or empty component disables that tuple for the row.
The date rule picks one representative per connected group. The fallback key
reads stored fields and affects only the listing view.

Summary and grouped-table blocks accept up to eight labeled metrics. Grouped
tables support `minGroupSize` and a `mapLabel` for the grouping field.
Time series and trends use `groupByPeriod` with the reader's injected time zone.
Histograms can apply `percentileClip` before counting buckets. See the
[listing types](../api/src/adapterEngine/listing/types.ts) for all block shapes.

### Paged listing reader

A bound feed opens its inline reader at `/?feed=<feedId>&listings=1` after the
usual account checks. Dashboard and Listings share period, deduplication and
range controls. Group selection filters in place. A headline count opens the
filtered grid. The Listings tab shows the grid total with the current population,
filters and deduplication. Emails displays the ordinary article list, with a
count when the complete feed has loaded.

The `listingTab` parameter selects `dashboard`, `listings` or `emails`. Search, filters, sort and page use
`listingState` (URL-encoded JSON). Existing links with listing state alone open
the grid, as do definitions without statistics. For example,
`/?feed=<feedId>&listings=1&listingState=%7B%22page%22%3A2%7D` opens page two.

The entry discovers available feeds at `GET /api/adapter-records/listings`. Direct links
skip discovery. `GET /api/adapter-records/listings/feed/:feedId` resolves the current
binding against the authenticated owner and reads a page. Foreign feeds, missing feeds
and feeds without readable listings all return the same 404. The binding-ID route
`GET /api/adapter-records/listings/:binding` is also supported. Append `/statistics`
to either route to aggregate the matching population when the Dashboard opens.
Both accept a JSON-encoded `state` query parameter. For example:

```json
{"page":2,"pageSize":50,"filters":{"price":{"min":20}},"sort":{"field":"price","direction":"asc"},"q":"desk","zone":"UTC"}
```

Pages start at one, default to 50 cards and accept up to 200. The default order is newest
observation followed by record ID. Declared visible filterable fields support both sort
directions and put missing values last. A binding can set `population` to `observations`
to include earlier and unresolved sightings. The default is `latestPerListing`.
Re-pinning to a later version of the same definition keeps the binding's records and
observations, including copied and pending sightings. Pages, chart windows, yearly
comparisons, monthly series and record search read the same stored history. A field
retains its value when its name and declared type match the source revision.
A missing, removed or retyped field reads as missing (SQL null), even when the old
and new types share a storage format. Record IDs and observation timestamps survive
the re-pin. For records predating observation capture with no known source revision,
only fields compatible across all possible source revisions are retained in reads.

All reader routes require an owner session and support private ETag revalidation.
The offline fixture helper `computeListingView` retains its input bounds.

### Declaring listing statistics

The original array of blocks remains supported. Use the object form for derived
ratios and a statistics-only population. For example:

```json
{
  "ratios": [{"name":"unitPrice","numerator":"price","denominator":"quantity","decimals":2}],
  "eligibility": [{"field":"category","equals":"sale"},{"field":"price","min":10,"ignoreZero":true}],
  "blocks": [
    {"kind":"summary","label":"Supply","measures":[
      {"label":"Items","step":{"helper":"count","params":{}}},
      {"label":"Upper quartile","step":{"helper":"percentile","params":{"field":"unitPrice","fraction":0.75}}}]},
    {"kind":"yearly","label":"Annual prices","dateField":"listed","sampleField":"unitPrice","minSample":10,"minYears":2,
     "measures":[{"label":"Median","step":{"helper":"median","params":{"field":"unitPrice","variant":"upper"}}}]}
  ]
}
```

Ratios accept numeric or money fields. A missing or zero operand has no ratio.
Omit `decimals` for raw division. Declare a second rounded ratio if the exclusion
floor and displayed measures need different precision. Numeric eligibility bounds
are inclusive and preserve missing values. `ignoreZero` also preserves zero.
A measure can request `positiveOnly` and display precision `decimals`. A block's
`sampleField` requires a known numeric value for every row in that block.

A grouped table accepts a zero-based `orderMeasure` for descending order,
`chartMeasure` for a bar chart, `missingLabel`, `filteredMinimum` for a narrowed
sample, and an enum `selectFilter` for drill-down. A monthly series with a
`comparisonFilter` overlays the matching and all-group series when a group is selected.
The comparison includes the first populated month. A separate trend block can
drop that month and compare rounded means. Set `minPoints` to 2 on a series to suppress
a single-point chart. Set `emptyValue` to `"flat"` on a trend for a neutral arrow when data is absent. A yearly block computes each metric
and its percentage change from the preceding represented year. Counts stay absolute.

A histogram accepts a fixed width or `niceSteps`. Optional `sizing` configures
`low` and `high` percentile fractions for the sizing span, `target` bin count,
`increment` for widths beyond the last step, `overflow` lower bound, `minSample`
and `minBins`. Both tails contribute to the counts. `clip` separately supports
discarding tails before binning. See the [capability inventory](adapters-listing-parity.md).

`searchFields` declares visible text, enum, numeric or money fields. Put it under
`view` to support collections without a card layout, or under `view.listing` to
override it for that binding. Numeric money searches use the amount. A range filter
can set `includeMissing`. Enum selectors may set `minimumOptions` to a sample
threshold across eligible rows in the current window. A high-cardinality selector
allows typing any value and suggests the first 200 groups. `dedupBeforeFilters`
keeps the same earliest or latest representative across window changes. Calendar
windows include the reader's current local date and clamp at shorter month ends.
Dates fall back through the configured fallback field to creation time.

### Upgrading the listing reader

Fresh installations load `tools/dev/schema.sql` and the standard runtime grants.
The baseline already includes these migrations. For an existing database with
the ingestion, records and authoring migrations (including the baseline at
`6835587`), first apply the [recap module migration](recap-modules-migration.md#up)
if it is missing. Then apply the missing listing steps once, in the order below,
before starting the combined API or copy CLI. Run `psql -X -v
ON_ERROR_STOP=1` as the schema owner in `tools/db/migrations/`. Supply
`-v runtime_role="$GOODBRIEF_RUNTIME_ROLE"` for privileges files.

| Order | Schema file | Runtime grants |
| --- | --- | --- |
| 1 | `adapter-copy-head.up.sql` | Existing record table grants |
| 2 | `adapter-issue-copy.up.sql` | `adapter-issue-copy-privileges.sql` |
| 3 | `adapter-listing-pages.up.sql` | `adapter-listing-pages-privileges.sql` |
| 4 | `adapter-listing-history.up.sql` | `adapter-listing-history-privileges.sql` |
| 5 | `adapter-listing-repin-fast.up.sql` | Existing function and table grants |

Use `--single-transaction` for each copy migration and its grants together.
The listing migrations manage their own transactions. Apply the listed
grants immediately after each schema file. Allow time for steps 3 and 4 to
build indexes and backfill existing records. Step 5 replaces trigger definitions
without a backfill. Later pins update only records whose search projection changes.

For a full reversal, roll back binding copies using the combined CLI, stop
writers and restore the earlier application. Apply the corresponding
`.down.sql` files in reverse order, using a transaction for each copy
migration. The copy down scripts refuse to discard active lineage or displaced
live heads. To return to the pre-recap baseline, finish with the
[recap downgrade](recap-modules-migration.md#compatibility-and-down) after
exporting any required edition and revision history. An installation retaining
the copy tools can stop after reversing steps 5 through 3.

A re-pin selects new cache keys for pages and statistics. A binding revision advances
in the same transaction as an issue-copy link, record or observation
insert, update or delete. A shared binding lock protects the read and cache fill.
Each binding retains up to 64 hashed slots shared by pages and summaries. The
key includes the owner, definition pin, canonical query, reader zone and calendar
day. Cache hits require the current revision. Responses larger than 512 KiB bypass
storage. The response limit is 8 MiB per request. The benchmark command is `node tools/perf/listing-view.mts` with a
disposable local `MCP_TEST_DATABASE_URL`.

Enum filters can declare a `chips` mapLabel on their grouping field. A summary
with `headline: true` displays its first measure, optional min/max range and
count link. Measures accept `display` with `prefix`, `suffix` and `compact`.
Measures of integer fields derived with `datePart` for the year use ungrouped digits.
A time series can name its `referenceHeadline` to show the overall value,
sample sizes and direction. Tables, time series and histograms with no rows
are omitted.

### HTML card layouts and observation statistics

The [saved-search definition](../api/src/adapterEngine/examples/saved-search-alerts/layouts.definition.json)
replays three layouts in one newsletter. Declare up to eight alternatives in
`extract.html.layouts`. With both `items` and `start`, each candidate item must contain a
matching start. A lone `start` selects the candidate directly. `ancestorLevels` can move up
one to eight elements. `includeFollowingUntil` extends the card by at most `maxFollowing`
siblings (default one, maximum eight), stopping before a sibling containing the stop marker or another card.
The innermost candidates are processed in document order. The first qualifying alternative
for a candidate supplies its columns.

A `requiredAnchor` tests an anchor's exact attribute value. `textEquals` matches exact text
and can serve as a fallback when the attribute is absent. Use `scope: "anchor"` to read that
link, or `scope: "document"` for a preheader. An `all` projection takes a selector, an
optional attribute and a limit of one to eight. Use a `textList` or `urlList` field. Every
URL in a gallery must pass the same URL policy as a single link.

Newsletter text fields can take `fromInput: "subject"` or `"receivedAt"`. A newsletter
layout reports `missingHtml` for an absent or blank body after envelope matching.
A crawler layout without `emptyResult` or `publish.mode` treats a fetched blank document
as `unrecognizedTemplate`. With `extract.expectedCount`, a leading integer in the
subject is compared with the number of structurally recognized cards before field
validation, selection and identity replacement. A missing required `match.bodyContains`
literal gives `unrecognizedTemplate`. When the body matches but no cards qualify,
either an expected count of zero or a satisfied `emptyResult` rule gives `matchedEmpty`.
Otherwise the zero-card outcome is `unrecognizedTemplate`.

To retry a broken HTML alert, add `"zeroIsFailure":"whenExpected"` inside
`extract.expectedCount`. A positive leading subject integer and zero accepted items
produce `unexpectedZero`, including missing HTML or rows rejected during validation.
`whenLinksPresent` also accepts a sanitized anchor matching the declared network
origins and paths as evidence. Use the subject-only form for empty bulletins with
allowed navigation links. Evidence takes precedence over an empty marker. An active
run records `unexpected_zero` and retries after one and two minutes, up to three
claims. A shadow run records the failure on its first attempt and ordinary delivery continues. Count disagreements are preview warnings. Existing definitions keep the
warning-only count comparison.

| Derivation | Output |
| --- | --- |
| `parseMoney`, `moneyAmount` | Parse a locale-specific amount with a declared currency, literal symbols and optional qualifiers. A qualifier alone retains its label and has a null amount. `moneyAmount` projects unqualified amounts in the requested currency. A range predicate followed by `count` gives the coverage of numeric prices. |
| `parseQuantity`, `specLine` | Require the declared unit for a quantity. The German spec-line grammar recognizes mileage, PS, kW, fuel, registration, litres/100 km, CO₂ in g/km and emission class. Decimal commas stay in the number. Unknown or conflicting tokens produce a field diagnostic. |
| `euroClass` | Read a complete Euro emissions label from an earlier text or enum field. The saved-search definitions keep the full `emissionClass` and derive the indexed card badge `emissionClassShort`, for example `Euro 6d-TEMP`. Missing and unrecognized labels give null. |
| `postalAddress` | Set `preserveBreaks: true` on a text column to keep HTML line breaks as newlines in the full address. Line breaks take precedence over commas, so commas within a line are preserved. Derive each of `street`, `postcode` and `locality` with `part` and `postcodeDigits`. A single postcode/locality line omits the street. |
| `mapToken` | Map the first configured literal with Unicode word boundaries to a declared enum value. Read a label or a text field populated by `fromInput: "subject"`. |
| `monthYear`, `datePart` | Accept a month/year with an optional literal prefix. A `month` field holds YYYY-MM. Extract the calendar year for cohort grouping. |
| `titleTruncated` | Flag a terminal ellipsis. A text field with `format: "literal"` preserves the supplied title, including whitespace. |
| `bucketFloor`, `ratio` | Floor a numeric field to a multiple of a positive size. A ratio accepts zero to eight decimals and defaults to rounding. With `zero: "null"`, a zero denominator gives null and a zero numerator over a nonzero denominator gives zero. |

Each statistic can select its `population`. Both choices use the rows remaining after
`extract.select`. `observations` keeps repeated identities. `latestPerListing` chooses the
most recent valid `observedAt` for each definition identity, with the later input row winning
ties and undated rows following the same tie rule. Omitting the option keeps the ordinary
preview items. Group observations on `observedAt` for a dated median or trend.
`observedChange` takes a numeric `field`, a `listingField` and a `dateField`. It returns
the difference between the last and first dated amounts for one supplied listing key.
Mixed keys, fewer than two dated amounts at distinct instants, or conflicting endpoint
amounts give null. All populations are local to the preview input.

## Opt-in ingestion

The API checks the owned feed binding on each newsletter delivery or crawler sync.

| Feed binding | Mail and crawler behaviour |
| --- | --- |
| Unbound | Use ordinary ingestion. Plain RSS continues through its feed handler. |
| Shadow | Continue ordinary ingestion on preview success or failure. Successful runs store the preview and counts. Failed runs store the error class. |
| Active | The binding owns publication. A recognized ordinary newsletter goes through the ordinary handler. |
| Paused, stopped feed or inactive definition | Skip bound work and retain history. |

A definition version stores validated A1 JSON (up to 256 KiB) and the SHA-256 digest of
its UTF-8 serialization with sorted object keys. Saving uses the expected integer base
version, starting at zero. Each binding pins a version, publication mode (`item` or
`issue`) and search choice. Saving a version alone leaves existing pins in place. Binding and
resuming require explicit confirmation by the authenticated feed owner. The app uses a
verified session and a receipt. An owner can also authorize MCP to
activate a [classifieds source](#classifieds-sources). See [owner-reviewed authoring](#owner-reviewed-authoring)
to promote a shadow binding.

The verified webhook enqueues the body selected by the pinned extraction format.
Shadow mail and crawls continue through their ordinary handlers even if the preview
fails or another worker holds the run lease. A failed shadow run is terminal and
logs only the error class. If run storage is unavailable or input admission is
rate-limited after identifying a shadow binding, ordinary ingestion still proceeds.
A failed binding lookup must be retried because the feed could have an active binding.

The ordinary article URL contains the feed ID and a digest of the Message-ID,
receiving email ID or signed event ID, in that order. Without any of those IDs,
the key hashes the feed, subject, supplied date and bodies. The article upsert
retains the original publication time for archiving undated retries. A retry
reuses an existing article URL when the owned raw row links the message or
receiving ID, or when the previous run identifies the article. Historical
timestamp URLs without a recoverable link can produce one additional article.
The binding queue uses the same delivery identifier to deduplicate mail.
A crawl uses its URL and a one-minute fetch bucket. The keys include the binding ID.
The existing feed-sync cron processes up to four ready runs per pass. A cron-authenticated
`POST /api/content/adapter-engine/process-next` can also process one ready run.
Both use the same PostgreSQL queue. A lease lasts 60 seconds. A transient active-run failure
can retry after one minute, then two minutes, up to three claims total. Pause fences
pending and leased work. Terminal active runs retain counts and the error class where
applicable. Successful shadow runs retain the A1 result in `checkpoint.preview`. Raw transport
headers and credentials are excluded from checkpoints.

Crawler hops use GET, manual redirects, the definition's exact origin/path policy,
pinned public DNS and one deadline across the hops of each attempt. The request ceiling
is debited on the run and survives lease replacement. A body is limited to the smaller of the
definition's byte cap and the preview limit of 128 KiB. New inputs and outbound GETs
have separate minute counters, each allowing 30 per definition and 120 per owner.
Each destination origin also allows 60 GETs per minute across owners. A failed debit
stops the request.

Set `"display": false` on a field to omit it from item and issue articles.
Listing cards cannot reference a field marked hidden. Records, observations and
owner-scoped reads retain its value. Articles always omit URL and URL-list fields,
including resolver inputs. A policy URL copied into another field also omits that
field from the article and from card text. The origin check applies across paths.
An omitted item title or an issue subject containing a policy URL falls back to
the definition name. Card text with an HTTPS URL is suppressed when the caller
omits the URL policy. Articles contain no outbound link. Publication and replay
apply these rules when writing an article.

The publication transaction rechecks the lease and ownership. Item mode updates
the article for a repeated identity. Issue mode groups the records of one delivery.
Records whose article was deleted retain a null link.
Search and clustering use the binding's publication marker, including after a binding
is paused. Inclusion requires explicit opt-in. The fixed MCP
`adapter_record` collection requires `articles:read`, verifies the feed, binding,
version, definition and optional article, and indexes the declared search fields. Shadow previews are available only in run storage.

### Issue articles and replay

A definition can declare `"publish": {"mode": "issue"}` or `{"mode": "items"}`.
The owner's confirmed binding must agree with a declared mode. Definitions that omit
the mode continue to use the binding's choice. Use the existing item selector or
layout, extraction columns and `identity.fields` to describe the children.

For example, a newsletter with `extract.html.items` set to `main > article` can declare
`"emptyResult": {"when": "marker", "marker": "There are no listings in this issue."}`.
When the item boundary matches nothing, the worker looks for the case-sensitive
literal (1–256 characters) in the sanitized HTML body text, or the input text for
other formats. An explicit `{"when": "noItems"}` accepts zero matches without a marker.
A recognized empty issue has preview outcome `matchedEmpty` and publishes one article
with zero children. With warning-only reconciliation, a conflicting subject count produces a warning. A matching
envelope with missing HTML gives `missingHtml`, which the worker records as
`missing_html`. An envelope mismatch leaves the preview outcome absent. The worker
records envelope mismatches and `unrecognizedTemplate` as `unrecognized_template`.

One delivery to a bound feed creates one issue article. Its child records reference
that article through `article_id`. Repeated keys within the issue share one child.
A later delivery can include the same key in its own issue. Receiving the same
message in another feed or account preserves that feed's separate issue and records.
Run counts report matched rows before validation and deduplication (`extracted`),
accepted items (`items`), new records (`inserted`) and new articles
(`articlesInserted`). Field identities count each accepted key once. Source
identities count each accepted observation, including repeated and pending cards.
A successful empty rule sets `empty` to true.

A signed-in owner can queue a finished or failed run with
`POST /api/content/adapter-engine/runs/:id/reprocess?generation=N`, using the run's
terminal generation. Full input replay requires a runnable binding still pinned to the run's
version and a recorded body. Mail
retains the selected input and crawls checkpoint the first successful GET body.
The consumer uses that snapshot, the original clock and version pin under a fresh
lease. Replay preserves record and article IDs. Older terminal runs that discarded
their input cannot be replayed. The input rate limits also apply to replay.

In active mode, transport, database and rate-limit failures retry after one and two minutes.
Permanent input, template, policy and processing errors terminate on their first
failure. Exhausting three claims, including expired leases, also terminates the run.
A terminal failure writes one owner-scoped incident in `error_logs` per binding
and error class. Later failures refresh that row. Its details contain the binding
ID and class. If incident storage fails, the shadow run still records its class.
A paused binding or a failed active delivery stops before ordinary crawler or AI work.

A newsletter can declare `notApplicable.subject` and/or `notApplicable.body`, each with
one to eight case-sensitive literal markers of up to 128 characters. Within the sender
scope, any marker in the subject or sanitized body text selects ordinary delivery before
listing matching or zero-count reconciliation. Both active and shadow modes retain the
decision under the delivery key. Shadow also stores the preview. Unknown templates
still follow the existing failure policy.

### Database operator migration

A fresh database restored from `tools/dev/schema.sql` includes the tables. The
baseline role installer grants the runtime read and insert access to version
snapshots. For an existing installation, apply the ingestion, typed-record and authoring migrations and their runtime grants before upgrading the API or consumers. Run the following
from the repository root as the baseline owner, with the normal psql connection
settings and the configured runtime group name.

```sh
psql -X --set ON_ERROR_STOP=1 --single-transaction \
  --set runtime_role="$GOODBRIEF_RUNTIME_ROLE" \
  --file tools/db/migrations/adapter-ingestion.up.sql \
  --file tools/db/migrations/adapter-ingestion-privileges.sql
```

Before upgrading, review existing active bindings. A deployment that previously
forced shadow previews will now publish through each active binding. Confirm
shadow mode or pause affected bindings first if publication should wait.

Remove the former engine setting from installation manifests and release inputs
in the same release that pins this revision. The install schema rejects unknown
properties. The CLI warns about unknown env-file settings and omits them from
rendered configuration. A leftover runtime variable is ignored.

To roll back, redeploy the previous revision of the API and consumers with its
matching installation configuration. For a schema rollback, first preserve any
required definition, record, run and audit history. If C4 is installed, roll back the typed
record migration described below first. The following owner operation
deletes the new tables and their indexes. Published articles stay in their feeds.

```sh
psql -X --set ON_ERROR_STOP=1 --single-transaction \
  --file tools/db/migrations/adapter-ingestion.down.sql
```

### Typed records and listing observations

Add `"filterable": true` to at most eight declared fields. Text, enum, URL and
YYYY-MM month values use text slots. Lists retain their ordered arrays in the
snapshot and use compact JSON text for whole-list comparisons. Number and
integer use numeric slots, date uses a calendar date, and boolean uses a
boolean slot. In source-identity definitions and filterable fields, extraction
also accepts the exact boolean strings `true` and `false` and canonical money
objects. Money slots retain the currency and any qualifier. Numeric comparisons
and sorting use the amount, including a qualified numeric amount. A null amount
has no numeric comparison value and sorts with missing values.
The database uses fixed owner/binding/field indexes. Long text uses an indexed
prefix with a full-value comparison for ties.

A listing definition can declare the following identity and delivery key.

```json
{
  "identity": { "source": "resolved.listingId", "scope": ["owner", "source"] },
  "observationKey": ["source", "messageId", "cardIndex"]
}
```

`source` in the scope is the owned feed. The identity source names a declared
text, enum, URL or integer field, or a JSON extraction path mapped to one such
field. A resolver-only identity can also use `resolved.<fieldName>` and omit that
field's extraction column. Each selected card keeps its zero-based input index, message ID (crawl
input key for crawlers), pinned version and typed snapshot. A signed mail
delivery supplies the observed date. Other inputs use the run's enqueue time.
Already queued A2 deliveries use their stored input digest for provenance.
Redelivery leaves the first snapshot intact. The current row uses the greatest
observed time, with live observations winning ties against copied ones, then the greatest card index and observation-key digest. Unresolved cards
remain individual observations. The owner-scoped `resolveObservation` store
function attaches a pending observation by ID. Both populations include the resolved
field in reads and filters. Storage preserves the original snapshot.
In issue mode, observations retain their listing identity across deliveries. Each
issue links its own child for each resolved identity, using the winning card in
that delivery. A pending card can resolve into a child of its original issue.
Replaying the issue reuses its observations and typed values. The latest listing
population selects across issues, while the history includes each saved card.
In preview, a source identity retains every selected observation with its original
card index. A `latestPerListing` statistic uses only resolved identities and
selects the latest dated row per key. An `observations` statistic also includes
pending cards. Existing `identity.fields` definitions retain their preview deduplication.

When the pin declares both `resolveLinks` and `resolved.listingId`, the worker resolves the declared `detailLink` URL field, or `link` if the definition omits a URL-typed `detailLink`. Credentialless GETs obey the origin, path, public-address and redirect checks, the lower of 8 KiB and the definition’s byte limit, a batch deadline and the run’s remaining request budget. Each hop debits the owner, definition and destination quotas. Duplicate links share one result per batch, and retries and replays reuse verified IDs for that observation. Policy failures stay pending. In active mode, transport failures (including timeouts and 5xx) and rate limits retry after one and two minutes. On claim three only verified cards create records. Issue articles also show a link-free Pending entry for each remaining observation. Shadow performs the same checks and saves its preview and counts (`resolved`, `unresolved`, `retried` and `linkFailures`) without publishing adapter records or articles.

The resolver stores the canonical URL alongside its verified listing ID in observation
resolution and record fields under the server-owned key `$canonicalUrl`. Definitions
cannot declare a field with that name. The verified ID from that URL keeps the existing
owner/feed identity across rotating tracking links. The extracted link stays in the
original snapshot. Each resolved article card has one escaped canonical anchor.
The listing reader uses the same URL and omits the link for pending or older ID-only
observations.

Owner replay of a terminal active run with pending listing cards repairs those saved
snapshots, even if the original mail body is unavailable. A cron can target the same operation with
`POST /api/content/adapter-engine/process-next?repairRun=RUN_UUID&generation=N`.
The server derives ownership from the locked run. A fresh repair pass gets the
pinned request budget and uses the usual quotas, deadline and three-claim ceiling.
During repair, run counts describe the current pass. The first repair preserves
the original delivery counts in `checkpoint.deliveryCounts`. Repeated requests
for the same terminal generation cannot start another pass.
Issue rendering uses the configured card display fields for pending observations.
A successful repair replaces the pending entry in its original position with one canonical link.
The worker reuses the original issue, observation and record IDs. Untargeted cron
continues to consume queued work. [Complete listing alert definition](../api/src/adapterEngine/examples/listing-alert.definition.json)

`readListingPopulation(owner, bindingId, options)` in the engine store returns
plain rows with `fields`, `id`, `identityKey`, `observedAt` (UTC ISO timestamp), `inputId`,
`cardIndex`, `definitionVersionId` and `cursor`. Set `population` to `latestPerListing`
for current rows or `observations` for history including pending cards. A2
current records remain readable even when they predate observation capture.

Pass `rows.map(row => row.fields)` directly to `computeListingView`. Both
populations return plain money objects for unqualified numeric amounts. A
qualified price displays as text such as `20 EUR negotiable`, or just the
qualifier when the amount is null. A null amount without a qualifier omits
the price. Boolean fields display as `"true"` or `"false"`, months retain
YYYY-MM, and list fields are omitted from this scalar reader projection.
Observation snapshots retain the original typed values. A field-sort cursor
carries its typed operand, or null in the missing-value part of the page.

The default page orders by newest date and ID. Supply up to eight
`filters: [{field, op, value}]` with `eq`, `lt`, `lte`, `gt` or `gte`,
or literal case-insensitive `contains` for text and enum fields,
and an optional `sort: {field, direction}` using `asc` or `desc`. Operands
use canonical field values, including `{"amount":12,"currency":"EUR"}`.
Missing sort values come last. To continue, pass the last row’s `cursor` as
`after` with the same query. Date cursors retain PostgreSQL microsecond precision.
The page limit defaults to 100 and accepts 1–500. Global search and story
clustering honor the binding's search choice. The feed's own record collection
remains available to its owner.

Apply the additive C4 migration after A2 as the baseline owner, before starting
an API version that reads typed records. Fresh databases include both migrations.

PostgreSQL sets `adapter_records.created_at` at insert time. For existing A2 records,
C4 copies `observed_at` once as a historical approximation. A trigger rejects updates
that change `created_at`. Owner and owner-plus-binding indexes page current records
by descending `created_at` and `id`. Listing views and observation history use event time.

```sh
psql -X --set ON_ERROR_STOP=1 --single-transaction \
  --set runtime_role="$GOODBRIEF_RUNTIME_ROLE" \
  --file tools/db/migrations/adapter-records.up.sql \
  --file tools/db/migrations/adapter-records-privileges.sql
```

Before upgrading the API or running the copy tool on an existing C4 database,
apply the copy migrations as the baseline owner. The first saves displaced live
projections. The second links copied history to live issue children. Fresh databases
include both. Skip the first command if the copy-head migration is already installed.

```sh
psql -X --set ON_ERROR_STOP=1 --single-transaction --file tools/db/migrations/adapter-copy-head.up.sql
psql -X --set ON_ERROR_STOP=1 --single-transaction \
  --set runtime_role="$GOODBRIEF_RUNTIME_ROLE" \
  --file tools/db/migrations/adapter-issue-copy.up.sql \
  --file tools/db/migrations/adapter-issue-copy-privileges.sql
```

The copy CLI reads `--max-rows` and the mapping option `fallbackIdentityColumn` per invocation.
Both are excluded from installation settings. For an optional operator copy, create a local JSON mapping like this one.
The source is an ordinary table in `public`. The owner and feed columns scope
every read. Supply a unique, immutable source row ID, an observed date or
timestamp, and column names mapped to declared fields. Map a numeric amount or a JSON money object
to a money field with a fixed currency. A list field accepts a PostgreSQL array
or a JSON array and applies its usual length and URL checks. Times without a zone use UTC.

```json
{
  "table": "sample_listings",
  "ownerColumn": "owner_key",
  "feedColumn": "source_key",
  "idColumn": "entry",
  "dateColumn": "seen",
  "fallbackIdentityColumn": "entry",
  "columns": {"listing": "key", "caption": "title", "amount": "price"}
}
```

Keep the staging table frozen across dry-run, apply and replay. The optional
`fallbackIdentityColumn` supplies a unique, immutable scalar for each row
missing any mapped identity field. Its nonblank textual value may use up to
1,024 characters. The stored key hashes the legacy namespace, table, column
and value. A fallback record has its own identity and an unlinked reader card.
Without this setting, a missing identity aborts the command. Other required
fields and all mapped values still undergo normal validation.

From the repository root, use the installed API toolchain and ordinary PostgreSQL
connection settings. The operator role needs temporary-table privileges for the
source ID uniqueness check. Each command holds the binding lock in one atomic
`READ COMMITTED` transaction. History reads after acquiring the lock see any
delivery that finished while the command waited. A cursor fixes the stage
snapshot for all fetches. The tool bounds each batch by row width, batches
inserts and projections, and enforces a 30-second timeout per SQL statement.
The lock lasts through commit or rollback. A live worker waiting on the same
binding has a 10-second statement timeout. Use the dry-run timing to choose
a quiet delivery window and check queued runs afterward.

`--max-rows N` defaults to 100,000. It bounds both the matched source rows
and the total copied observations in this binding, including earlier imports.
Rollback requires a ceiling at least as large as the existing copy. Dry-run
performs the same writes as apply, reports matched and newly inserted counts,
then rolls back. A duplicate source ID, invalid row, exceeded ceiling or
statement failure aborts the whole command.

Listings pages and statistics cover the full binding after a copy. Page size
and serialized response size remain bounded independently of the copy ceiling.

For a `resolved.listingId` definition with canonical path templates, map both the
listing ID and the resolver's URL field (`detailLink` when declared as a URL,
otherwise `link`). Copy makes the reader link clickable only when the full
normalized URL matches an allowed canonical path for that row's exact ID.
Tracker URLs, mismatched IDs, and extra query strings or fragments stay unlinked.
Verification runs offline and is stored with the copied observation.

Reapplying the same row IDs is idempotent and preserves their original
verification. To refresh an earlier import, use rollback and apply again.
For item publication, all sightings of one identity share a current record.
The latest observed timestamp wins at PostgreSQL precision. A live sighting
wins an exact tie, followed within each provenance by card index and observation
key. A newer copy can change the record fields while preserving its ID and
published article. In issue mode, live children remain delivery-scoped. Copied
sightings share the newest live child for that identity. Listing views and search
show the winning sighting under that child’s ID. The published child and issue
article keep their original fields. A copy-only identity has one unpublished
record until a live issue supplies a child. Replay an earlier issue import
with the same mapping to attach existing copies to their live children.

Rollback removes the binding's copied observations and their typed values,
restores the displaced fields and live observation pointer, and accounts for
live deliveries received since apply. It also preserves pre-observation
records, inherited live links, article deletions and issue children. Both
commands leave the staging table intact.

```sh
api/node_modules/.bin/tsx tools/db/copy-adapter-records.mts dry-run "$OWNER" "$BINDING" mapping.json --max-rows 20000
api/node_modules/.bin/tsx tools/db/copy-adapter-records.mts apply "$OWNER" "$BINDING" mapping.json --max-rows 20000
api/node_modules/.bin/tsx tools/db/copy-adapter-records.mts rollback "$OWNER" "$BINDING" --max-rows 20000
```

With the disposable local PostgreSQL database from `docs/local-development.md`,
run `tools/perf/rehearse-adapter-copy.sh` for the 9,327-, 10,000- and 20,000-row
rehearsals. The 9,327-row collision sample runs in both publication modes with
the same 300 overlapping identities. The other item samples retain 150 live-only
identities. Each rehearsal checks every head against ranked history and prints
table fingerprints, replay inserts and apply and rollback times in milliseconds.
The collision sample also measures reader pages, windowed statistics, cache
revalidation and MCP exact counts. See the [measured results](adapters-listing-parity.md#copy-into-a-binding-with-live-deliveries).

To withdraw this change, roll back the binding copies with this tool, stop
writers, and restore the previous application version. Reverse listing steps 5 through 3 first as described
in [Upgrading the listing reader](#upgrading-the-listing-reader). Then run
`psql -X --set ON_ERROR_STOP=1 --single-transaction --file tools/db/migrations/adapter-issue-copy.down.sql --file tools/db/migrations/adapter-copy-head.down.sql`.
The migrations refuse to discard active lineage or a saved live head.

For a C4 schema rollback, first complete the copy withdrawal above. Preserve
required observation history and stop API versions and workers that use C4. Run
`psql -X --set ON_ERROR_STOP=1 --single-transaction --file tools/db/migrations/adapter-records.down.sql`
before the A2 schema rollback. The C4 down migration retains A2 records and articles.

### Classifieds sources

Create a source with `POST /api/classifieds` or `create_classifieds_source`. Supply a
`title` (1–200 characters, trimmed), optional `category` (up to 120 characters) and
`kind`. An `email` source allocates a newsletter address and takes no URL. A `crawl`
source requires a public HTTPS `url` of up to 4,000 characters and the ordinary
crawler provider credentials. Each owner can create up to 25 sources. Both kinds
start hidden from All and excluded from scheduled recaps.

`GET /api/classifieds` and `list_classifieds_sources` return `sources`, including
unbound feeds. Filter by `feed_id` or request `include_total` for `total_count`.
Pages are ordered by feed UUID. The default `limit` is 25 (range 1–100).
While `has_more` is true, pass `next_cursor` as `cursor` to continue.
Each source includes its title, category, kind, feed ID, inbound address (null for
crawl), binding and status. Status is `paused` if the feed or binding is paused or the definition is inactive,
`needs_setup` for an unbound feed, or the binding mode (`shadow` or `active`).
The binding includes its ID, mode, publication mode, paused flag, definition ID
and version. `listing_count` is the default Listings grid total for the source.
It uses the pinned population, filters and deduplication defaults and is zero
for a source without a listing view.
`last_delivery_at` is the latest recorded adapter run start, archived email arrival
or crawler extraction. `accepted_sender` is the pinned match's address or domain.
Both values can be null.

Use the existing proposal and replay tools to test a definition with `view.listing`.
The app uses the verified session receipt flow below. With `articles:read` and the
`sources` write permission, `activate_classifieds_source` can confirm a passing
proposal for an owned classifieds feed. Supply the feed and proposal UUIDs and
the reviewed base revision, candidate digest and fixture digest. The transaction
checks the current head, saves the version, binds the feed and audits the owner
under `confirm_mcp`. Defaults are active mode, issue publication and search off.
Ordinary feed update and delete routes, `source_update` (including
`extraction_config_patch.paused`) and `delete_feed` with `confirm: true` also
apply to classifieds. [MCP inputs and grants](../docs-site/src/content/docs/mcp/tools/sources.md)

In the reader, the Classifieds gear opens Manage sources. The plus action creates
an email or crawl source inline. Review accepts listing and non-listing samples,
or a proposal ID from an assistant. Stored newsletter articles supply the subject
and body. Enter their sender before sending samples to the model. A bound
definition exposes its current passing edit for review. New, unbound proposals
can be reopened by ID. Activation uses the verified session receipt and binds
the source in active issue mode with search inclusion disabled.

### Owner-reviewed authoring

The API mounts `/api/adapter-authoring` and exposes the scoped MCP authoring tools.
Use an authenticated owner session and JSON request bodies. For a saved-search
newsletter, the public layouts definition and its recorded fixtures are in
`api/src/adapterEngine/examples/saved-search-alerts/`.

1. POST `/proposals` with `candidate`, `baseRevision` and `samples`. Omit
   `definitionId` for a new draft at revision zero. To edit, submit the owned
   definition ID and its current revision. The response returns `proposalId`,
   `definitionId`, `baseRevision`, `candidateDigest` and `fixtureDigest`. A draft
   parent holds the audit history. Its first executable version requires confirmation.
2. Supply one to eight `positive` and one to eight `negative` preview inputs
   inside `samples`. All samples must match the candidate’s `kind`. For
   `newsletter`, supply `sender` and `subject` with optional `body`, `receivedAt`
   and `baseUrl`. For `crawler`, supply `url` and the recorded response `body`.
   Optional `samples.now` fixes epoch milliseconds for rolling windows and defaults to zero.
   Each body is limited to 128 KiB. The canonical candidate and combined
   fixtures each allow 256 KiB, with up to 256 proposals per owner. Proposal
   writes and replays share minute limits of 30 per definition and 120 per owner.
   MCP also applies its existing 256 KiB request limit.
3. POST `/test` with the returned `proposalId`. GET `/proposals/:id` to
   review the candidate, SHA-256 digests and result. Results report items,
   rejected rows, field diagnostics, the ingestion outcome and a pass flag for
   each sample in `result.positive` and `result.negative`. An envelope mismatch is reported as `unmatched`.
   Positives must produce items or a recognized empty result. Negatives must
   produce zero items with no warnings or rejected rows. The combined report allows
   1 MiB. Render its strings as text.
4. Once all samples pass, POST `/receipts` with the reviewed `proposalId`, `candidateDigest`,
   `fixtureDigest`, `baseRevision` and `operation` set to `confirm`. To bind a
   feed, include `binding` with `feedId`, `mode` (`shadow` or `active`),
   `publishMode` (`item` or `issue`) and boolean `includeInSearch`. POST
   `/confirm` with that exact object as `intent` and the returned `receipt`.
   Receipts expire after 15 minutes. Each edit or new receipt invalidates
   prior receipts for the definition. The server checks the current revision
   and commits receipt consumption, version, optional binding and audit together.
   Success returns `version` (its `id`, `version` number and `digest`) and `bindingId`
   (null without a binding).
5. To promote a shadow binding, propose the same candidate as an edit with its
   `definitionId` and current `baseRevision`. Test it, mint a receipt with
   `binding.mode` set to `active` and the same `feedId`, `publishMode` and
   `includeInSearch`, then confirm. The binding keeps its ID and moves to the new
   version. Queued shadow deliveries keep their original version and remain preview-only.
6. To restore previously confirmed content, use its original proposal and
   digests with `operation: "rollback"` and the current base revision. Mint
   and consume a fresh receipt. Restoration appends a version. Feeds omitted
   from the confirmation keep their pins. A conflicting bind aborts the transaction.

Read proposal state from the review response. A null `result` means there is no
stored test report. When `result.passed` is false, inspect the failing samples
before proposing a revision. A new proposal for the definition marks its unconfirmed
predecessor `superseded: true`. A successful confirmation sets `confirmedVersionId`.
Retesting a superseded, confirmed or stale proposal returns HTTP 409.

MCP maps `propose_adapter` to the proposal inputs above. Both
`test_adapter_proposal` and `get_adapter_proposal_result` take a single
`proposalId`. All three require `articles:read` and the `sources` write
permission. The receipt and model routes require a verified owner HTTP session.
[Authoring walkthrough](../docs-site/src/content/docs/adapters/authoring.md)

POST `/model` with `samples`, `baseRevision` and optionally `definitionId` to
request a candidate using the owner's Gemini credential. Include `view: "listing"` for a classifieds proposal that must declare a listing card. This sends the supplied
samples to the model. Each call uses the repository default model, one attempt,
an 8,192-token output ceiling and a 30-second deadline. The authoring budget
uses tokens, with a cap of 262,144 per owner per UTC day and four requests per
owner per minute. The server reserves input and output capacity before generation,
then commits metered usage or releases a known unbilled failure. A crash or
unknown charge leaves the full reservation charged. A meter reading above
the reserved ceiling blocks further generation for that owner and UTC day.
Invalid output is discarded. Before a new definition exists, model calls share
one archived audit parent per owner and source kind. A valid candidate gets
its own draft. Audit events contain operation names and digests. Ingestion
uses the confirmed JSON.

Fresh baselines include the authoring tables. For an existing database, apply the
A2 migration first and run the following as the baseline owner.

```sh
psql -X --set ON_ERROR_STOP=1 --single-transaction \
  --set runtime_role="$GOODBRIEF_RUNTIME_ROLE" \
  --file tools/db/migrations/adapter-authoring.up.sql \
  --file tools/db/migrations/adapter-authoring-privileges.sql
```

To remove authoring storage, redeploy the previous revision, stop authoring traffic and
preserve any required proposals, receipts and cost history. Run
`psql -X --set ON_ERROR_STOP=1 --single-transaction --file tools/db/migrations/adapter-authoring.down.sql`
before any A2 rollback. Confirmed versions, bindings and A2 audit history stay in A2 storage.
