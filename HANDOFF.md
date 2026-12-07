# Handoff

Branch docs/repo-hygiene-and-doc-rules starts at 6e876822 (main after the
listing label and fallback dedup change).

AGENTS.md now has a docs ownership map and upkeep rules: every PR updates the
docs it affects, user-visible changes update docs-site and the landing copy in
site/ in the same PR, and HANDOFF.md is rewritten with every merge while test
counts go in the PR body. docs/session-workflow.md adds PR body contents,
public authorship and branch cleanup. The PR template has a maintainer
checklist. docs/github-settings.md describes the current repository settings.

scripts/check-markdown-links.mjs checks relative links in repository Markdown
outside docs-site/src and runs in Application checks with its unit test.
.github/dependabot.yml groups security updates per ecosystem and keeps
version updates off.

The landing copy in site/ gains the share image and its meta tags, uses the
current Recaps and AI assistants labels and links the install guide. Docs and
one toast use Settings, Connections, AI assistants instead of AI Connections.

Verification for this branch is in its pull request. Next: review, CI on the
reconciled head, then the maintainer's landing and upload steps.
