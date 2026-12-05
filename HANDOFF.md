# Handoff

PR #103 on security/mcp-credential-lifecycle includes #104 at bc3bfb1. The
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

MCP and private podcast reads check owner eligibility. Disabling AI
Connections retires outstanding grants. Drain old instances and repeat
disablement on the updated API for owners who must stay disconnected.

Exchange and refresh check Firebase afresh. Bearer and private podcast reads
may reuse a positive result for 30 seconds per instance. An inconclusive
lookup returns 503.
