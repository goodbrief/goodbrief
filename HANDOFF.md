# Handoff

Branch fix/listing-dashboard-polish starts at public main 67b595e1.

Listing statistics format measures of derived year fields without grouping.
Empty tables, series and histograms are omitted. Manage Classifieds and
MCP return listing_count from the default Listings population and dedup
query. The Listings badge and grid use the same total.

Both application typechecks and builds passed. Lint reported 42 warnings
and zero errors. All 555 frontend tests passed with CI layout checks
enabled. The API suite passed 2,702 tests with two scoped skips. The
optional property browser test passed separately. The vehicle and property
fixture passed 30 assertions across 1280 and 390 pixels.

Review hosted checks on the exact PR head before landing. The listing
definition schema and database schema require no changes for this fix.
