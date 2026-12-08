# Handoff

Main now includes the client render sanitizer hardening.

Changed in this change: src/lib/markdownUtils.ts provides one hardened
sanitizeHtml helper (article and ai_markdown modes) reusing OMIT_HTML_TAGS,
isHiddenElement, and stripInvisibleUnicode from api/src/lib/previewText.ts and
safeHttpUrl from src/lib/embeddedMedia.ts. Shared previewText rules strip
invisible filler/format Unicode while keeping ZWNJ and emoji ZWJ, and drop
elements hidden by utility classes, sub-1px fonts, zero-alpha colors,
zero-scale transforms, or offscreen positions. sanitizeHtml forbids unsafe
tags, inline styles, data-*, srcset, and untrusted classes, enforces safe
schemes with noopener noreferrer and no-referrer, and discloses mismatched URL
link text. Deleted the custom marked link renderer and regex addTargetBlank.

AI chat, summaries, story updates, notes, and Agent News use ai_markdown mode
to block arbitrary remote/data/blob images while keeping signed attachments and
cached images working. TextOnlyContent reuses previewText, ImageLightbox
validates URLs with no-referrer, and external thumbnails set no-referrer.
ChartStyle is unchanged. Docs updated in agent-news.md and changelog.md.

Verified: CI green on the PR head.

Remaining work, decided by the maintainer: ai_actions for recap writes over MCP,
an MCP rate limit, and role separation for article and story chat prompts.

This checkpoint describes code and CI state. It is not a release instruction.
