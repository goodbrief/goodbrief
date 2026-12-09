# Handoff

Main is 7042916. It includes #175 (visible content inside font-size:0 newsletter
layout wrappers) and #176 (safe newsletter layout attributes kept in HTML
sanitizing). Both are merged; #176 was landed by fast-forward from
`fix/newsletter-layout-attrs`.

Cause of the cut-off newsletter: DOMPurify runs `ALLOWED_URI_REGEXP` on every
attribute outside its URI-safe list, so the ingest sanitizer's http(s)/mailto-only
regexp in `api/src/lib/emailHtml.ts` also dropped presentational `width`,
`height`, `align`, `valign` and similar attributes. Without `<img width=...>`
two large images render at intrinsic size and widen the layout to about 1040px
in an 800px pane.

Fix (#176): `api/src/lib/layoutAttributes.ts` adds one `uponSanitizeAttribute`
hook, shared by the server sanitizer and the web sanitizer
(`src/lib/markdownUtils.ts`). It keeps those layout attributes only when the
value is a number, percentage, pixel length, allowed keyword or colour. Strict
mode and URL-attribute checks are unchanged. Regression tests cover both
sanitizers.

Verified: CI green on the PR heads of #175 and #176.

Stored issues keep their old sanitized HTML until rebuilt. The content of the
three affected newsletter issues (670-672, two stored copies each) was rebuilt
from the raw emails after the fix, so their images carry width attributes again.

Remaining work: none planned. Open items are tracked in the issue list.

This checkpoint describes code and CI state. It is not a release instruction.
