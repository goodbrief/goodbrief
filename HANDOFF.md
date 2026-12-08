# Handoff

Branch fix/pi-visible-text-ingest starts from origin/main 3f3ff85.
Server-side visible-text extraction now uses one shared inert DOM path
in api/src/lib/previewText.ts and api/src/lib/htmlPreview.ts that drops
hidden elements, non-content tags, comments, and invisible Unicode
(via exported stripInvisibleUnicode) while keeping paragraph breaks and
emoji ZWJ sequences. Replaced the regex HTML-to-text paths in xml.ts,
articleExtract.ts, recapInputBudget.ts, articleImages.ts,
youtubeAvailability.ts, and the article and story routes.

Hardened api/src/lib/emailHtml.ts (sanitizeEmailHtml and
stripHiddenHtml) to strip hidden elements and invisible Unicode at
newsletter, web, RSS, and podcast ingest, and sanitized newsletter
archive HTML returned over MCP in api/src/lib/mcpReadTools.ts. Enforced
http(s)-only feed item URLs via safeExternalUrl in xml.ts, rss.ts,
feeds.ts, podcastRss.ts, publicationSources.ts, and POST /api/articles
(reserving note:// for notes feeds and rejecting caller-supplied
newsletter://). No schema changes or row rewrites; render-side
hardening belongs to a separate PR.

Verified state: root lint, root and API typechecks, API build, root and
non-integration API test suites, Markdown link check, and privacy range
scan pass locally. Database integration tests were skipped without a
local PostgreSQL service.

Remaining work: open the PR for fix/pi-visible-text-ingest, wait for
CI, and land via an approved identity-preserving merge path.

This checkpoint describes code and CI state. It is not a release instruction.
