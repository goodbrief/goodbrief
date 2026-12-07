---
title: "How do I connect an MCP client to GoodBrief?"
description: "Enable AI assistants access, register a remote HTTP client, approve browser consent and verify a read."
answer: "Enable AI assistants access, copy the installation’s remote MCP URL into a compatible client and sign in through the browser. Approve only the grants needed for the task, then verify the connection with a small read."
---

1. Open **Settings → Connections → AI assistants** in an approved GoodBrief account. Enable access and copy the server URL. For a reader using `https://api.example.com`, the endpoint is `https://api.example.com/mcp`.
2. Add a remote HTTP server to the client. Select OAuth and automatic registration. GoodBrief supports public clients with authorization code, S256 PKCE and refresh tokens.
3. Follow the browser prompt, sign in and review the client name and scopes. Grant article reads for this first check. Editing and settings reads are separate choices.
4. Return to the client and refresh its tools. Ask it to call `list_tags` with `{"limit": 1}`. An empty page is a successful read on an empty library.
5. Review or revoke the connection in AI assistants. After changing grants, refresh discovery to see newly available tools.

## Client guides

- [Codex CLI](/mcp/connect/codex/)
- [Claude web, Desktop and Claude Code](/mcp/connect/claude/)
- [ChatGPT](/mcp/connect/chatgpt/)
- [Cursor](/mcp/connect/cursor/)
- [VS Code with GitHub Copilot](/mcp/connect/vscode/)
- [Gemini CLI](/mcp/connect/gemini-cli/)
- [Grok web](/mcp/connect/grok/)

[Connection troubleshooting](/mcp/troubleshooting/) · [What the grants allow](/mcp/scopes/)

**Source files** `src/components/McpSettings.tsx`, `api/src/routes/mcp.ts`, `api/src/lib/mcpAuth.ts`.
