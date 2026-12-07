# Handoff

Main is at 35419737. It includes the reviewed security updates from #159
and the post-merge HANDOFF and changelog record from #160.

Root resolves react-router-dom and react-router 7.18.5, and
typescript-eslint 8.74.0 with nested minimatch 11.0.10 (root minimatch
3.1.5 is unchanged). Api resolves fast-xml-parser 5.12.1 and optional
@google-cloud/firestore 9.4.1 / @google-cloud/firestore-api 0.7.1,
removing the nested google-gax 5.0.8, rimraf, glob and minimatch
subtree. security/dependency-policy.json was reviewed on 2026-12-07.
docs-site and tools/pages-deploy lockfiles are unchanged. Open
Dependabot alerts on this tip are zero.

Carried state: set-based listing re-pin with operator migration
tools/db/migrations/adapter-listing-repin-fast.up.sql; site/ is the
only marketing-page source, with a hashed landing.js URL and
revalidate Cache-Control; the enterprise-interest form and Markdown
link checks are in tree.

Open work in this repo: issue #152 (retire one-off migration tools)
and issue #39 (self-host install on a separate Google Cloud project).

This checkpoint describes main. It is not a release instruction.
