# Listing populations and analysis

This inventory describes the reference behavior and its generic definition mapping.
All labels, amounts, dimensions, units and thresholds belong to the binding's pinned definition.

- [x] Supply is the count of eligible purchase listings. The grid also includes rentals and implausible observations. Summary measures include the upper median positive price, area and rooms, and the upper median, minimum, maximum and sample count of rounded price divided by area. Report area and rooms distributions with histograms.
- [x] Exclude a nonzero price below the configured floor, excessive rooms or area, and an unrounded nonzero price/area below its floor from statistics. Keep unknown values for supply. Measures that require a value use their own sample.
- [x] The grid and dashboard share postcode, inclusive price/area/rooms bounds, calendar windows and optional dedup. The reference dashboard accepts missing numeric values under a range, whereas an HTTP numeric comparison requires a known value.
- [x] All time is the default. Three, six, twelve and twenty-four calendar months use event date with observation time as the history fallback and creation time for records. Group timestamps in the reader's zone.
- [x] Optional dedup defaults on in the reference. Keep the earliest occurrence of an address, city, price, area and rooms tuple, then display newest first. Use a stable tie breaker. Enable latest per identity or the full observation population in the definition.
- [x] Postcode selectors are ordered by code and require ten eligible rows. Compare postcode groups by descending upper median unit price, with count, mean unit price, mean price and mean area. Use a missing-code group. Require ten ratio samples, or one under advanced filters. Selecting a group shows its figures and filters its cards.
- [x] Monthly unit price series has upper median, rounded mean, minimum, maximum and count. Drop the first populated month and draw the chart when two months remain. Compare the first and last remaining means for up/down/flat, using a flat arrow with fewer than two months. A selected postcode compares its monthly median against the all-postcode median on the same months, including its first month.
- [x] Price histogram requires five priced rows. The 5th–95th percentile span sets a target width for about thirty bins. Choose a configured nice step, round up beyond the last step, retain both tails, and group values at or above a cap into an overflow bin. Sort occupied bins by lower bound. The reference draws the chart from three bins.
- [x] Yearly table needs ten priced rows with ratios in total and two represented years. Count, upper median price and upper median unit price per year are ordered chronologically. Percentage changes compare with the preceding represented year, rounded to one decimal. The first year has no change.
- [x] HTTP search uses literal text across address, city and raw text, inclusive numeric bounds, optional feed, one or multiple postcodes, category and lower event date. Full count precedes paging. Newest event first; reference HTTP default 200, maximum 500.
- [x] Collection and global library text search also cover postcode and string representations of price and rooms. Preserve owner and parent checks, optional date bounds, exact count and full-history paging. Binding opt-in controls global discovery. The reader defaults to 50 cards and caps pages at 200.


The [definition and route reference](adapters.md#declaring-listing-statistics) gives the
configuration keys. Numeric bounds, the purchase category and units are supplied by the
definition. Use `positiveOnly` for the price, area and room medians and `sampleField`
for ratio-based comparisons. Choose `variant: "upper"` for the reference median, including
even samples. Area and rooms had median cards in the reference; the histogram block also
supports their full distributions. The MCP collection caps pages at 100, with an exact
count on request. The HTTP search supports pages of 500 and `sort=observed_at`.

## Disposable database benchmark

Run `node tools/perf/listing-view.mts` with a disposable loopback PostgreSQL 17
`MCP_TEST_DATABASE_URL`. The suite times the cold statistics response over linked
copied observations and compares it with independent source-row arithmetic.

The [earlier benchmark](https://github.com/goodbrief/goodbrief/blob/1685685d5a1404a7ddefbc9b42b276f10dbdbde9/docs/adapters-listing-parity.md#disposable-database-benchmark)
records historical paging, cache and collection timings.

## Copy into a binding with live deliveries

`tools/perf/rehearse-adapter-copy.sh` copies 9,327 synthetic rows into each publication
mode. The collision sample has 8,915 listing identities, 50 fallback keys and 362
repeat sightings. All 300 existing live identities overlap. Each mode produced
8,965 heads and 9,627 observations. Of the heads, 200 retained a live winner.
The issue binding retained all six published articles and 300 published children.

The table gives milliseconds for 20 requests per operation. Cold timings clear
only the binding's response cache. The deep page is page 180 with 15 cards.
The filtered page matches copied titles and sorts them ascending. Each statistics
count is checked against independently ranked observations. The MCP query requests
two records and the exact total of 8,765 matching heads. No manual analyze is run.

| Request | Issue p50 | Issue p95 | Item p50 | Item p95 |
| --- | ---: | ---: | ---: | ---: |
| First page, cold | 32.4 | 45.0 | 11.0 | 14.2 |
| Page 180, cold | 31.2 | 34.5 | 16.9 | 22.3 |
| Filtered and sorted, cold | 62.0 | 73.2 | 45.0 | 54.1 |
| Statistics, all time | 16.4 | 25.1 | 11.2 | 14.3 |
| Statistics, 3 months | 32.8 | 42.0 | 32.0 | 45.7 |
| Statistics, 6 months | 39.8 | 69.7 | 35.0 | 42.7 |
| Statistics, 12 months | 46.4 | 50.9 | 35.6 | 45.4 |
| Statistics, 24 months | 50.9 | 61.1 | 42.2 | 49.4 |
| Cached conditional GET, HTTP 304 | 2.0 | 2.9 | 1.9 | 2.8 |
| MCP broad search with exact count | 233.1 | 286.5 | 308.6 | 515.1 |

Issue apply and rollback took 6.193 s and 1.120 s. Item apply and rollback took
10.002 s and 2.757 s. Both replays inserted zero rows. The page and statistics
validators changed on copy. Rollback restored the five ordered fingerprints for
records, observations, typed values, articles and issue-copy links. The binding
revision advanced and the old page validator fetched the restored population.
