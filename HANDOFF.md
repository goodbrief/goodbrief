# Handoff

Branch fix/listing-statistics-performance is one commit on the listing reader
change (PR 128, 61a995e), which sits on the recap widget placement change
(PR 126, b1b8f1c) on main at 87b787b. Land them in that order by fast-forward.

The listing statistics query now computes histogram bounds and bucket width
once per histogram. PostgreSQL previously sorted the full numeric sample for
each eligible row. Uncached statistics transactions also disable JIT locally.
On disposable PostgreSQL 17 the synthetic dashboard returned within two
seconds at 10,000 and 50,000 observations; the parent timed out unfiltered.
The ten-second statement timeout still applies. No DDL is required.

The histogram regression exercises copied observations, deduplication, exact
bucket counts, sample gates and range and enum filters.

The reader change makes definitions with statistics open on Dashboard, shows
card images from hosts without CORS headers, and formats prices and m².
Remaining: owner review, merges, private pin, deploy, owner v2 re-pin.
