# Handoff

PR #109 on security/edge-route-limits follows #110 at 1e39fff.
Eight single-parent commits start at main 8b9f533.

The docs site restricts framing and the install guides use example resource
names. Renew the reader's security.txt before 1 December 2027.

Signup decisions store digests with a 24-hour deadline. Follow
tools/db/migrations/signup-decision-tokens.md to bind the mail signing secret,
drain traffic and jobs, check legacy tokens and migrate. Verify approved and
pending readers on the matching API before reopening.

Newsletter routing tries full addresses in order, then requires a unique feed
across local parts. Feed creation assigns its address and edits preserve it.
MCP and private podcast reads check owner eligibility. Disabling AI Connections
retires grants. Drain old instances and repeat disablement where needed.
MCP limits feed and health fields. Admin CSV exports escape formula-like cells.
Both signup paths audit only new profiles.

The cache checks raster type and signature on write, reuse and read. Apply the
edge policy, drain old API revisions and purge shared entries. Browsers may
retain prior responses for 30 days. Only successful image responses are cached.

The edge limits OAuth, auth, account-security and newsletter routes per IP.
Configure the bindings in infra/edge-worker/README.md. Reader HSTS is one year
with includeSubDomains and no preload on Pages and Firebase Hosting.

CI scans the PR head for approved author, committer and trailer identities.
Before each landing, run scripts/check-ff-landing.sh on fetched main and its
exact green child. Verify the public range and push checks after landing.
