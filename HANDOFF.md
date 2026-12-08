# Handoff

Branch fix/pi-mcp-untrusted-envelope starts from main 5af6525, which
already contains four prompt-injection hardening changes: shared
escaping for episode brief and recap emails, one visible-text path that
drops hidden HTML and invisible Unicode before model input and at
ingest plus http(s)-only feed item links, strict research link and
grounding-redirect validation with bounded model and speech inputs, and
this branch.

This branch marks third-party content in MCP tool results with one
shared content_trust projection in api/src/lib/mcpUntrustedContent.ts,
appends one untrusted-content suffix to content-returning tool
descriptions, requires articles:read for preview_recap_edition (prior
recaps only with recaps:read) and redacts feed titles there, adds
destructive hints to recap deletes, and documents the guidance in the
MCP docs, llms.txt and the consent dialog.

Carried state: recap, adapter and settings allow-list work from earlier
sessions is unchanged; site/ is the only marketing-page source.

Remaining work, decided by the maintainer and not built yet: require
ai_actions for recap prompt, model and schedule writes over MCP; add a
rate limit for MCP tool calls. Pending code changes: client-side
sanitizer hardening that blocks auto-loading remote images in model
output, and role separation for article and story chat prompts.

This checkpoint describes code and CI state. It is not a release instruction.
