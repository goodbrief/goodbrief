# Handoff

Branch docs/remove-hosted-app-mentions starts at 40ddcdd on origin/main.
This is a local documentation change, not a release.

The README directs readers to install GoodBrief in their own Google Cloud
project. The docs homepage links to the self-hosting requirements. The first
feed guide starts in the reader on that installation and walks through
previewing, following and syncing a feed, then tagging a saved article.
The marketing page gives the MIT license in its access line. Its visible FAQ
and structured data give the same answer about running GoodBrief yourself.

The security policy covers defects in the published software and limits testing
to installations the reporter owns or has permission to assess. The existing
private reporting paths, disclosure process and safe harbor remain in place.

A repository search found no remaining instances of the retired wording and
no test assertions that needed updating. The docs prebuild snippet check passed.
All 18 local Markdown links in the edited pages resolve to repository targets.
Playwright verified the access line and expanded the self-hosting FAQ at 1440
and 390 pixels. The visible answer matched the JSON-LD at both widths.

The checkout lacks the docs dependencies and rendered output. The Astro build
and rendered-site link check remain for CI. The history privacy scanner may need a deeper clone than this checkout.
The remaining work is to open the PR and merge after CI passes.
