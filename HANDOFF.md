# Handoff

Main now includes the client render sanitizer hardening, the ai_actions
requirement for AI-affecting recap MCP writes, a per-user MCP rate limit, and
prompt fencing for model inputs. The planned prompt-injection work is complete.

Prompt fencing: api/src/lib/promptFence.ts holds the untrusted-data system
rule, a nonce-tagged JSON-encoded data fence, a short-field cleaner and a
user-role context prepender. Article and story chat keep third-party text out
of the system role. Native Gemini streaming supports system_instruction, and
the other prompt builders (media, publications, PDF import, crawler diffs,
research, metrics, recap policy, summaries, fact-check, suggestions) apply the
shared rule. Stored crawler change reports, fallback summaries and fact-check
HTML go through strict mode of sanitizeEmailHtml before storage. Strict mode may
drop images in some change cards.

Verified: CI green on the PR head.

Remaining work: none planned. Open items are tracked in the issue list.

This checkpoint describes code and CI state. It is not a release instruction.
