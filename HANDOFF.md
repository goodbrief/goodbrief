# Handoff

Main includes #179 (landing page wording), landed by fast-forward from
`site/landing-wording` on top of dab4347 (#178).

What changed in `site/home.html`: the h1 is now "A brief you can check, from
every source you follow." The lead opens with newsletter overload. The primary
button links to the Google Cloud install guide. The feature cards are
reordered so the cited brief, the combined library and the MCP question come
first. The starter table adds newsletter intake and the OPML, Pocket and
Feedly-board imports. The FAQ and its JSON-LD are rewritten to match. Title,
meta, og and structured-data descriptions say open source and self-hosted.
`site/llms.txt` matches. The docs changelog has an entry. No CSS, script or
app code changed.

Claims were checked against the docs and the importer code. There is no
Omnivore importer and no published cost figure, so neither is claimed. Google
Cloud stays the only install.

Verified: site tests pass locally, JSON-LD parses, the visible FAQ matches the
JSON-LD, and CI is green on the #179 head.

This checkpoint describes code and CI state. It is not a release instruction.
