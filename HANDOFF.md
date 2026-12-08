# Handoff

Branch fix/pi-episode-email-escaping starts from main 3f3ff85. YouTube
episode brief, podcast episode brief, and digest HTML emails now share
one escaping markdown-lite renderer (`renderEmailMarkdown` and
`renderEmailMarkdownLine`) in api/src/lib/html.ts. Raw HTML tags,
attributes, and HTML links render as escaped text; markdown links require
`safeExternalUrl`; markdown images render only escaped alt text; and
email subjects strip CR/LF characters.

`POST /api/digests/youtube-recap` now requires an owned YouTube feed and
article (`a.content_source = 'youtube'` and `f.feed_type = 'youtube'`),
sends a plain-text body alongside HTML, and omits the source link when
`article.url` is not a valid `http(s)` URL. `weatherEmailHtml`,
`errorLogger.ts` (deleting its local partial escaper), and crawler error
cards in `api/src/feeds/adapters/crawler.ts` now use `escapeHtml` from
`api/src/lib/html.ts`. `@example.com` sender placeholders are unchanged.

Verified locally: root lint, root and API typechecks, root and non-DB API
unit test suites, Markdown link check, and the privacy scan over
`origin/main..HEAD` pass. DB integration tests were skipped without a
local Postgres instance.

Remaining work: open the PR for fix/pi-episode-email-escaping, wait for
CI, and land via an approved identity-preserving merge path.

This checkpoint describes code and CI state. It is not a release instruction.
