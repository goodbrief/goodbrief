# Handoff

Main is at fcaa283a. That tip includes #162, which retired the finished
one-off migration tools and unused verifiers and added a documented
public operator command at dist/scripts/migrateProviderKeys.js for
leftover provider-key migration.

The settings-cleanup tool, the adapter-copy CLI and rehearsal script,
and the unused verifier scripts were removed. The live recap import
path, the provider-key helper, the copy engine, and every database
down migration remain. HANDOFF was not rewritten in #162.

Carried state: reviewed security updates from #159; set-based listing
re-pin with operator migration
tools/db/migrations/adapter-listing-repin-fast.up.sql; site/ is the
only marketing-page source, with a hashed landing.js URL and
revalidate Cache-Control; the enterprise-interest form and Markdown
link checks are in tree.

This tip is not pinned and not released. It goes out with the next
release.

Open work in this repo: issue #39 (self-host install on a separate
Google Cloud project).

This checkpoint describes main. It is not a release instruction.
