Branch feat/listing-chip-scroll updates PR #135 from f93a8a5.

Dashboard and Listings share one horizontally scrolling locality row. Time,
Unique and Filters keep their compact wrapping layout. The authoring preview
computes eligible localities and their labels once.

The shared Index heading uses the app's focus-visible ring classes. The
Listings route still moves focus to the heading and suppresses the indicator
for that automatic focus call.

Frontend tests, lint, typecheck and build passed. API typecheck and the built
browser fixture passed. The fixture checks the saved Listings route at desktop
and mobile widths and verifies the focused title has no visible outline or ring.

Land #126, #128, #129, #131, #132, then #135. Rebase #133 onto the new #135
head and keep its settings UI on src/components/ui/tabs.tsx.
