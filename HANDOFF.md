# Handoff

PR #134 brings feat/classifieds-service at b9a164d together with main at
4ffe7555. The merge keeps the listing history, shared feed controls and
Settings changes from main. The adapter guide describes both the current
listing behavior and the classifieds creation and approval contracts.

Implementation commit 9382803 adds REST and MCP operations to create and
list owned classifieds sources. An owner can retrieve an inbound address
before a source has a binding. Creation uses the ordinary feed defaults,
crawler provider checks and a serialized limit of 25 sources per owner.
Existing feed operations handle edits, pause and deletion.

The app and MCP share a transaction that checks the locked proposal, its
passing test and the definition head before writing a version and binding.
The app consumes a verified-session receipt. MCP requires the sources grant,
an owned classifieds feed and a listing candidate, and records confirm_mcp.
The service uses the existing schema.

Both typechecks, builds and the API startup import passed. On PostgreSQL
17, 2,699 API tests passed, including nine classifieds cases. Two API
tests were skipped. The frontend passed 531 tests with five skips.
Lint reported zero errors and 42 warnings. The MCP reference matched
discovery. The docs build checked 40,656 references across 190 pages.
Dependency signatures, provenance and advisory checks passed. Hosted CI
covers PostgreSQL 15 and the image builds before maintainer review.
