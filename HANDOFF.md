# Handoff

PR #110 on security/commit-identity-gate follows #106 at efefd4a.
The seven single-parent commits start at main 8b9f533.

The docs site restricts framing and the install guides use example resource
names. Renew the reader's security.txt before 1 December 2027.

Signup decisions store digests with a 24-hour deadline. Follow
tools/db/migrations/signup-decision-tokens.md to bind the mail signing
secret, drain traffic and jobs, check legacy tokens and migrate. Verify
approved and pending readers on the matching API before reopening.

Newsletter routing matches full addresses in order. Local-part fallback
requires one matching feed. Feed creation assigns its receiving address
and edits preserve it.

MCP and private podcast reads check owner eligibility. Disabling AI
Connections retires outstanding grants. Drain old instances and repeat
disablement for owners who must stay disconnected. MCP limits feed and
health fields. Both admin CSV exports escape formula-like cells. Both
signup paths audit only newly inserted profiles.

The image cache verifies raster type and signature on write, reuse and read.
Apply the edge policy, drain old API revisions and purge shared image entries.
Browsers may retain prior responses for 30 days.

The privacy scanner checks authors, committers and identity trailers against
the reviewed policy. CI scans the actual PR head. Before each landing, fetch
main and run scripts/check-ff-landing.sh on main and its exact green child.
Verify the public range and push checks after each approved fast-forward.
