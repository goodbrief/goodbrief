# Handoff

Branch `fix/newsletter-layout-attrs` (from main 0d308a2, local only, not pushed).
Fallback branch `fix/newsletter-width-fit` (6173a4a, measuring JS) is kept but not
built on.

Cause of the cut-off Benedict's Newsletter: DOMPurify runs `ALLOWED_URI_REGEXP`
on every attribute outside its URI-safe list, so the ingest sanitizer's
http(s)/mailto-only regexp in `api/src/lib/emailHtml.ts` also dropped
presentational `width`, `height`, `align`, `valign` and similar attributes.
Without `<img width=...>` two large images render at intrinsic size and widen
the layout to about 1040px in an 800px pane. Present since the initial public
release; not caused by the 8 Dec releases.

Fix: `api/src/lib/layoutAttributes.ts` adds one `uponSanitizeAttribute` hook,
shared by the server sanitizer and the web sanitizer (`src/lib/markdownUtils.ts`).
It keeps those layout attributes only when the value is a number, percentage,
pixel length, allowed keyword or colour, and drops other values. It respects
allow-lists, so strict mode is unchanged. URL attributes are still checked.
Regression tests cover both sanitizers.

Stored newsletters keep their old sanitized HTML until rebuilt. A scoped
rebuild dry-run for the Benedict's Newsletter rows is prepared outside the repo;
no DB writes were made.

This checkpoint describes code and CI state. It is not a release instruction.
