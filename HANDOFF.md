# Handoff

The fix/classifieds-mobile-menu branch starts at 04c1146a. The commit
"Use the shared mobile menu on classifieds feeds" addresses issue #141.

The Listings workspace introduced a separate inline menu in 1685685. Change
67b595e1 already contained it, and a030e99d kept it. Opening navigation on
Dashboard or Listings placed the short menu above the pane and left the
pane exposed. Index now uses its shared fixed mobile sidebar and backdrop
for both tabs. The listing views stay in the main pane.

The focused regression cases cover both tabs, including the sidebar position
and the selected tab while navigation is open. Both failed against the
previous layout. Frontend typecheck, lint, tests and build passed locally.
Chromium verified the overlay against All Articles in a dark phone viewport
and exercised the desktop sidebar with synthetic fixtures. WebKit was
unavailable locally.

Review the pull request after hosted checks pass on its exact head.
