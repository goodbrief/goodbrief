# Handoff

Main now includes the client render sanitizer hardening and the ai_actions
requirement for AI-affecting recap MCP writes.

The recap change uses one shared missingRecapWritePermission helper for tool
discovery and execution. set_recap_module_prompt and rollback_recap_revision
always need ai_actions alongside settings. create and update recap edition need
it when model, schedule, enabled, email_enabled or period_mode is set. create
and update recap module need it when prompt_snippet is set. Other recap writes
stay on settings. MCP docs and changelog are updated.

Decision: existing MCP connections with settings but not ai_actions lose these
writes (maintainer-accepted).

Verified: CI green on the PR head.

Remaining work, decided by the maintainer: an MCP rate limit, and role
separation for article and story chat prompts.

This checkpoint describes code and CI state. It is not a release instruction.
