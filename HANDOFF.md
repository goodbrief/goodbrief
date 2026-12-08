# Handoff

Branch fix/pi-research-media-bounds starts from origin/main 3f3ff85.
Story research validation in api/src/lib/storyResearch.ts now checks
inline links, reference-style definitions, autolinks, and bare URLs
against verified evidence and rejects raw HTML tags. Metric redirect
resolution in storyMetrics.ts and metricBatch.ts now reuses
directStorySources from storyEvidence.ts, removing the duplicate
substring checks and resolveRedirectUrl.

PDF-to-note import in api/src/routes/content.ts now bounds downloads to
25 MB via readPrivateObject and strips model-emitted attachment control
comments through the shared api/src/lib/noteAttachments.ts helper.
ArticleView.tsx and NoteEditor.tsx now share that helper and treat only
the trailing app-written attachment block as authoritative.

Content-driven model and speech calls now enforce bounded caps with
actionable errors: 20 summary chunks and cleaned 80-character speaker
names in podcastProcessing.ts, 30 PDF chunks in
publicationProcessing.ts, 120,000 characters and 40 chunks in TTS
narration, and shared message/context/payload limits across chat,
fact-check, and story-suggestion routes via api/src/lib/llmInputBounds.ts.
Affected docs and changelog entries are updated.

Verified locally with root lint, root and API typecheck, root and API
test suites, Markdown link checks, and the privacy range scan.

Remaining work: open the PR for fix/pi-research-media-bounds, wait for
CI, and land via an approved identity-preserving merge path.

This checkpoint describes code and CI state. It is not a release instruction.
