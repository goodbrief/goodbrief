# Handoff

The listing reader change on feat/listing-reader-dashboard-images is one
commit on the recap widget placement change (PR 126, b1b8f1c), which is one
commit on main at 87b787b. Land 126 first by fast-forward, then this.

Definitions with statistics open on Dashboard. A postcode or group opens its
matching Listings grid. The URL restores the selected tab and filters. Older
page links still open the grid. Listing cards display allowed HTTPS images
from hosts without CORS headers, and failed images are hidden. Typed prices
use Swiss grouping, and square-metre quantity badges display m². Definitions
bind the typed money field to price and the area label to a badge. See
docs/adapters.md for card fields and the database upgrade order.

Recap: legacy import and new Settings widgets use after_body. The operator
repair in docs/recap-modules-migration.md previews by default; apply is a
separate approved step after deploy.

The change adds no migration. The screenshot output directory is a test-only
setting, and the install contract verifies its exclusion. Remaining: owner
review, fast-forward merges, private pin, API and Pages deploy, repair dry run.
