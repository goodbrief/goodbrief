# Handoff

Branch feat/listing-inline-pane adds one commit above bd874f0 (PR 129).
The stack starts at main 87b787b and proceeds through PRs 126, 128 and 129.

The feed reader opens engine Listings in its main pane. Existing saved URLs
restore the dashboard, filtered grid or page. Emails clears the listing route
and returns to the feed. The header link opens the reader again. The authoring
preview keeps its offline controls.

The built reader was exercised at desktop and phone widths with the real
service worker controlling the page. Cross-origin images decoded and the
keyboard, postcode drill-down, pagination, history and reload checks passed.
The mobile navigation can expand in the page while the feed remains visible.

Review and fast-forward the stack from oldest to newest. Downstream readers
that replace the main page need to incorporate its inline pane when updating.
