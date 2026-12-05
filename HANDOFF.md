# Handoff

PR #104 on security/newsletter-recipient-routing includes #102 at 24f93e4. The
stack starts from main 8b9f533.

The docs site sets a framing policy. Self-hosting guides use example resource
names. The reader serves /.well-known/security.txt with the reporting form and
policy. Renew it before 1 December 2027.

Signup decisions use a digest with a 24-hour deadline. Follow
tools/db/migrations/signup-decision-tokens.md. Bind the dedicated mail signing
secret, gate and drain profile traffic and jobs, check for shared legacy
tokens, apply the up migration, and verify approved and pending readers on the
matching API before reopening.

Newsletter delivery checks full addresses in order. Fallback requires one
newsletter feed across all recipient local parts. Feed creation assigns the
receiving address and edits preserve it.

The reader shows Listings for a newsletter or crawler feed when the
owner-scoped binding probe succeeds. The adapter engine defaults off. Listing
pagination uses immutable creation time and record ID. The PostgreSQL store
and app mount, comparison runs and cutover remain tracked in #61, #63 and #64.

Roll out feed creation, editing and webhook handling together. Existing
receiving addresses need no migration.
