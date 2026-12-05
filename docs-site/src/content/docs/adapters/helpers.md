---
title: "Built-in adapter helpers"
description: "Inputs, outputs and worked examples for the version 1 helper registry."
---

A definition refers to reviewed functions by name and passes literal JSON parameters. For example, `{"helper":"median","params":{"field":"amount","variant":"upper"}}` requests the upper median of the numeric `amount` field. The interpreter checks the name, parameters, field types and pipeline order before it processes input. A definition cannot import a module, evaluate JavaScript or supply a callback. Adding a helper requires a change to the public schema and registry. [Registry](https://github.com/goodbrief/goodbrief/blob/main/api/src/adapterEngine/helpers/registry.ts) · [Parameter types](https://github.com/goodbrief/goodbrief/blob/main/api/src/adapterEngine/helpers/types.ts)

## Derive one field

Each helper reads the current row. A derived field can refer to an earlier declared field. Missing input generally leaves the output absent. A malformed present value from a unit or month parser can produce a field warning or reject a required field. The number parsers support `de-DE`, `de-CH`, `fr-CH` and `en-US`.

| Helper | Parameters and result | Example input → output |
| --- | --- | --- |
| `parseMoney` | `field`, `locale`, `currency`, optional literal `symbols` and `qualifiers`. Returns a money object. | With German locale, EUR, symbol € and qualifier VB, `12.400 € VB` → `{"amount":12400,"currency":"EUR","qualifier":"VB"}`. A qualifier alone gives a null amount. Swiss locales accept apostrophe and narrow no-break space grouping and the whole-currency suffixes `.–`, `.-` and `.—`, including `CHF 1’250’000.–`. |
| `moneyAmount` | `field`, `currency`. Returns the unqualified amount for that currency or null. | `{"amount":12400,"currency":"EUR"}`, EUR → `12400`. |
| `parseQuantity` | `field`, `locale`, `unit` (`km`, `PS`, `kW`, `squareMetres` or `rooms`). Area accepts m², m2 and qm. Rooms require one to eight literal unit `words`, such as `["Zimmer","Zi.","rooms"]`. All of `3.5 rooms`, `3,5 rooms` and `3½ rooms` give 3.5. | `38.500 km`, German locale, km → `38500`. |
| `postalAddress` | `field`, `part` (street, postcode or locality) and `postcodeDigits` (1–10). Separate the optional street from the postcode/locality with a line break, or use a comma if the label has no line breaks. | `Lane 2, 0123 Example Town` → postcode `"0123"`. |
| `mapToken` | `field` and up to 16 literal `{from,to}` pairs. NFC-normalized, case-insensitive matching requires a Unicode word boundary on either side of the literal. The first configured match wins. Each output must be a declared enum value. | `Rental alert` with `[{"from":"rental","to":"rent"}]` → `rent`. |
| `euroClass` | Text or enum `field`. Accepts the whole label with an optional `Schadstoffklasse` prefix, Euro level 1–7, optional letter a–e and optional TEMP suffix after the letter. Ignores case and normalizes whitespace and common hyphens. Missing or unknown labels give null. | `Schadstoffklasse EURO 6D‑TEMP` → `Euro 6d-TEMP`. |
| `specLine` | `field`, `part`. Reads one of `registration`, `km`, `powerPS`, `powerKW`, `fuel`, `consumption` (l/100 km), `co2` (g/km) or `emissionClass` from recognized German spec tokens. | `85 kW (116 PS), Benzin`, part `powerPS` → `116`. |
| `monthYear` | `field`, `precision: "month"`, optional `prefix` and `formats` (`M/YYYY`, `MM/YYYY`). Returns a month string. | `EZ 3/2021`, prefix EZ → `2021-03`. |
| `datePart` | `field` of type date or month and `part: "year"`. Returns a number. | `2021-03` → `2021`. |
| `bucketFloor` | Numeric `field`, positive `size`. Returns the lower bucket boundary. | `38500`, size 10000 → `30000`. |
| `ratio` | Numeric `numerator` and `denominator` fields, optional `rounding` (round/ceil/floor), `decimals` (0–8) and `zero: "null"`. Defaults to rounding to zero decimal places. | 5 divided by 2 with one decimal → `2.5`. A zero denominator gives null. The zero option lets a zero numerator over a nonzero denominator produce 0. |
| `normalizeText` | String `field`. Returns NFC-normalized, trimmed, lowercase text with whitespace collapsed. | `"  CITY   Tour "` → `"city tour"`. |
| `mapLabel` | String `field` and `table` of unique `{from,to}` pairs. Returns the exact match’s label or null. | `ev` with `[{"from":"ev","to":"Electric"}]` → `Electric`. |
| `titleTruncated` | Text or enum `field`. Returns a boolean for a terminal ellipsis. | `Aster City…` → `true`. |

## Select, group and summarize rows

Use predicates in `extract.validate` to reject individual rows with diagnostics. Use `extract.select` to filter or deduplicate in the declared order. A `view.statistics` pipeline can continue from rows to groups, then to a series of metric values. A terminal scalar or histogram ends the pipeline. Date helpers accept calendar dates or ISO instants with an explicit offset.

| Helper | Parameters and result | Example input → output |
| --- | --- | --- |
| `plausibleRange` | Numeric `field`, `min`, `max`, `inclusive`. Returns a boolean. | With bounds 0 and 100, value 100 → true for inclusive bounds, false for exclusive. |
| `inTimeWindow` | `dateField`, optional `fallbackField`, `window` (`all`, `last3Months`, `last6Months`, `last12Months`, `last24Months`). Returns a boolean using the supplied clock. | At 2026-12-01 UTC midnight, 2026-09-01 → true for the three-month window. |
| `dedupByFields` | Tuple `fields`, `dateField`, optional `fallbackField`, `keep` (earliest/latest), `order` (input/dateAsc/dateDesc). Returns selected rows. | Two cards keyed 41 dated March 1 and 3, keep latest → March 3 card. Incomplete tuples stay separate. |
| `percentileClip` | Numeric `field`, `pLow`, `pHigh` (0–1). Returns rows inside the inclusive cutoffs at sorted index floor(n × p), capped at the last index. | Values 1, 2, 3, 99 with 0 and 0.5 → rows with 1, 2, 3. |
| `groupByField` | Scalar `field`, optional `minGroupSize` (default 1). Returns sorted `{key,items}` groups. | Fuel labels EV, Gas, EV with minimum 2 → EV group with both matching rows. |
| `groupByPeriod` | `dateField`, optional `fallbackField`, `period` (day/week/month), IANA `zone`, optional `dropFirst` and month `format` (YYYY-MM/YY-MM). Returns chronological groups. | 2026-12-01 grouped by week in UTC → group key `2026-11-30` (Monday). |
| `minGroupSize` | Group input, `size`. Keeps groups with at least that many rows. | Groups of 2 and 3, size 3 → group of 3. |
| `count` | `{}`. Counts rows, including those missing a numeric field. | Three cards, one unpriced → 3. |
| `min` | Numeric `field`. Returns its smallest value. | 8, 12 → 8. |
| `max` | Numeric `field`. Returns its largest value. | 8, 12 → 12. |
| `mean` | Numeric `field`, optional `rounding` (round/ceil/floor). Returns the average. | 8, 11 → 9.5, or 10 with ceil. |
| `median` | Numeric `field`, `variant` (lower/upper/mean). Returns the chosen middle value. | 8, 12 → 8, 12 or 10 respectively. |
| `observedChange` | Numeric `field`, `listingField`, `dateField`. Returns last minus first for one listing at distinct instants. Mixed keys or ambiguous endpoints give null. | Listing 41 observed at 12400 then 11900 → −500. |
| `histogram` | Numeric `field` and either `bucketSize` or increasing `niceSteps` (choose the first step ≥ span/10, else the largest). Returns occupied buckets. | 10, 12, 21 with size 10 → `[{"bucket":10,"count":2},{"bucket":20,"count":1}]`. |
| `trendDirection` | `{}`, applied to a series of `{key,value}` points. Compares the endpoints, returning up/down/flat or null for missing endpoints. | Monthly values 8, 12, 10 → `up`. |

Numeric min, max, mean and median skip missing values and return null for an empty sample. A metric applied to grouped rows produces one `{key,value}` point per group. For instance, group observations by month and then take the median of unqualified EUR amounts.

## Resolve a listing link

`resolveRedirects` is the network helper. A top-level `resolveLinks` reference declares its parameters. The caller of `resolveLinks(links, params, deps)` supplies the definition’s network policy, authenticated owner and definition IDs, and a quota limiter. Each input gets an ordered result with `status` (verified/unverified/refused), `reason` and `hops`.

- **Canonical path.** Supply `allowedHosts`, `forbiddenPathPatterns` and optionally `method`, `maxHops`, `canonical` and `acceptFinalLocationAtLimit`. With canonical origin `https://cars.example.com` and path `/car/{id}`, a verified `/car/41` yields `id: "41"` and the canonical URL. The default method is HEAD. GET is explicit and bounded.
- **Embedded destination.** `embeddedDestination: {"origin":"https://example.org","pathPrefix":"/CL0/"}` reads one encoded URL segment after the allowed prefix. It ignores the tracking suffix. Use `canonical.paths` for up to eight alternatives such as `["/buy/{id}","/rent/{id}"]`. The decoded destination must pass the host, path and forbidden-path rules. A canonical match charges the scoped quota and verifies locally, without DNS or HTTP. A different allowed destination follows the bounded GET policy.
- **Query ID.** The following parameters accept one redirect from a tracking path to a known detail path. A Location ending in `/detail?item=41&campaign=daily` at the target origin yields `listingId: "41"` and `canonicalUrl: "https://cars.example.com/detail?item=41"`. Repeated or malformed keys cannot establish identity. The target gets a public DNS check without an HTTP fetch.

```json
{
  "helper": "resolveRedirects",
  "params": {
    "source": {"origin": "https://links.example.com", "path": "/open"},
    "maxRedirects": 1,
    "target": {"origin": "https://cars.example.com", "path": "/detail"},
    "key": {"queryParam": "item", "format": "digits", "cardinality": "one"},
    "canonicalQuery": ["item"]
  }
}
```

The worker uses credentialless HTTPS GET on port 443 for listing links, checks each origin, path and public address, and caps each response at 8 KiB or the lower definition limit. The query-ID form requires `network.maxRedirects` of at least one. A batch shares a deadline, duplicate links share a result, and GETs share the run request budget across claims. Owner, definition and destination quotas apply. Active runs retry transient failures after one and two minutes, then count any remaining pending cards. Shadow runs store the preview on success or the error class on failure. Ordinary delivery continues. Authoring previews stay offline. [Listing identity and persistence](/adapters/definitions/#listing-identity-and-observations)
