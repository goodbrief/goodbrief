# Handoff

Branch site/single-landing-source starts at 0aadad8e (main after the
repository hygiene and doc ownership change).

site/ is now the complete and only source of the marketing page. It holds
home.html (renamed from index.html), the demo script, the share image,
_headers, _redirects, robots.txt, sitemap.xml and llms.txt. The deployed tree
is site/ without its README plus public/favicon.ico. The operator's release
deploys it from the pinned public commit, in the same release as the reader.

scripts/site.test.mjs checks the served file set, a 200 rule per file, the
legacy and docs redirects, strict security headers, allowed origins with no
network calls, robots, sitemap, llms.txt and the share image. It runs in
Application checks next to the Markdown link check.

AGENTS.md names site/ as the only landing source. Every user-visible feature
change updates site/ in the same PR.

Verification for this branch is in its pull request. Next: review, CI on the
reconciled head, then fast-forward landing and the operator release.
