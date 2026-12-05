# Handoff

PR #102 on security/hash-signup-decision-tokens includes #101 at ead039a. The
stack starts from main 8b9f533.

The docs site sets a framing policy. Self-hosting guides use example resource
names. The reader serves /.well-known/security.txt with the reporting form and
policy. Renew it before 1 December 2027.

Public guides use the self-hosted setup introduced in #108.

When preparing a release, rebuild the docs and reader and regenerate the
Firebase Hosting config. Check the headers and reporting file on the served
sites.

Signup decisions use a digest with a 24-hour deadline. Follow
tools/db/migrations/signup-decision-tokens.md. Bind the dedicated mail signing
secret, gate and drain profile traffic and jobs, check for shared legacy
tokens, apply the up migration, and verify approved and pending readers on the
matching API before reopening.

The reader shows Listings for a newsletter or crawler feed when the
owner-scoped binding probe succeeds. The adapter engine defaults off. Listing
pagination uses immutable creation time and record ID. The PostgreSQL store
and app mount, comparison runs and cutover remain tracked in #61, #63 and #64.

The API commits the mail attempt before dispatch. A verified poll retries the
same message and link with the original idempotency key. Rollback requires
another drain and the down migration.
