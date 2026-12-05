# Handoff

PR #101 on docs/security-headers-and-placeholders includes main at 8b9f533.
The stack starts from main 8b9f533.

The docs site sets a framing policy. Self-hosting guides use example resource
names. The reader serves /.well-known/security.txt with the reporting form and
policy. Renew it before 1 December 2027.

Public guides use the self-hosted setup introduced in #108.

The documentation checks cover both generated text indexes, internal links and
MCP tool discovery. The hosting example and renderer include the reporting
file. Search and guide navigation are covered at desktop and mobile widths.

When preparing a release, rebuild the docs and reader and regenerate the
Firebase Hosting config. Check the headers and reporting file on the served
sites.

The reader shows Listings for a newsletter or crawler feed when the
owner-scoped binding probe succeeds. The adapter engine defaults off. Listing
pagination uses immutable creation time and record ID. The PostgreSQL store
and app mount, comparison runs and cutover remain tracked in #61, #63 and #64.

The docs branch previously passed its link and MCP reference checks, reader
hosting tests, and desktop and mobile navigation tests. PR checks track the
integrated commit.
