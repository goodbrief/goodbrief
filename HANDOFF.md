Branch feat/listing-chip-scroll is one commit above fe5a622 (#132).

Dashboard and Listings use a shared ChipGroup for one horizontally scrolling
locality row at every width. Time, Unique and Filters keep the compact wrapping
layout. The existing TabsList in src/components/ui/tabs.tsx scrolls on overflow.
The offline preview computes eligible locality options and chip labels once.

Frontend tests, lint, typechecks and builds passed. The synthetic browser
fixture verified both views at 1280 and 390 pixels, including horizontal scroll
and inline navigation. Listing API and histogram tests passed.

Land #126, #128, #129, #131, #132, then this PR. Rebase #133 afterward and keep
its settings UI on src/components/ui/tabs.tsx. #130 is the later second deploy.
