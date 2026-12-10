# Handoff

Main includes #178 (docs and marketing discovery changes), landed by
fast-forward from `docs/agent-search-discovery` on top of 05a6149, the
HANDOFF rewrite after #175 and #176.

Docs site: a small Starlight footer override adds a "GoodBrief project site"
link to https://goodbrief.co/ under the pagination on every page. The shared
Head component adds `og:image` and `twitter:image` pointing at the existing
marketing share image on goodbrief.co, so no image is duplicated. The docs
`llms.txt` and `llms-full.txt` start with a short description of GoodBrief
taken from the docs overview and a link to the project site, ahead of the
existing untrusted-content note.

Marketing site source (`site/robots.txt`): names the AI search and training
crawlers that the docs robots.txt already names, each with `Allow: /`. The
site test for robots.txt matches. Nothing in this change touches the app
hostname or its crawler block.

Verified: CI green on the #178 head; docs build and link check, and the
landing-page tests pass locally.

Not done: longer meta descriptions on docs pages with short ones. An MCP
registry listing was not approved.

This checkpoint describes code and CI state. It is not a release instruction.
