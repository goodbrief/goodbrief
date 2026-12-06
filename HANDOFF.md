# Handoff

The listing reader change on feat/listing-reader-dashboard-images follows
ff66b04. Definitions with statistics open on Dashboard. A postcode or group
opens its matching Listings grid. The URL restores the selected tab and
filters. Older page links still open the grid.

Listing cards can display allowed HTTPS images from hosts without CORS
headers. Failed images are hidden. Typed prices use Swiss grouping, and
square-metre quantity badges display m². Definitions can bind the typed
money field to price and the stored area label to a badge. See
docs/adapters.md for the card fields and existing database upgrade order.

The frontend and API typechecks, reader tests and frontend build passed.
The paged reader was exercised against disposable PostgreSQL with desktop
and mobile Chromium. The screenshot output directory is a test-only setting.
The install contract verifies its exclusion. The change adds no migration.

The reader commit is 5082bb7. Its follow-up documents the test setting.
The two-commit branch needs maintainer handling for single-commit landing.
