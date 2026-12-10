# Handoff

Main includes #180 (public-hygiene wording), landed by fast-forward from
`docs/public-hygiene-wording` on top of 4ad9f17 (#179, landing page wording).

What changed in #180: the "Public hygiene (mandatory)" section of `AGENTS.md`
now also bans the maintainer's own agent or bot names and their run schedules,
production record IDs (post, feed, user or other UUIDs from a real deployment)
and machine-local paths from agent or maintainer machines in commits, issues,
PRs, commit messages, logs and fixtures. It says to refer to the owner as "the
maintainer". A new bullet notes that issue and PR edits keep a public revision
history, so text is scrubbed before posting rather than edited afterwards, and
that agents relaying reports from other agents rewrite them neutrally before
filing. The last checklist item of `.github/pull_request_template.md` mentions
bot or agent names, production IDs and local paths. No code changed.

Earlier, #179 reworded `site/home.html` and `site/llms.txt` around a brief you
can check, with matching FAQ, JSON-LD and docs changelog entries.

Verified: the markdown link check passes, and CI is green on the #180 head.

Remaining work: none planned. Open items are tracked in the issue list.

This checkpoint describes code and CI state. It is not a release instruction.
