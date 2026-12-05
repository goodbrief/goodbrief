# Handoff

Branch `feat/recap-modules-ui` at `85c1bd8` has a pending merge from
`origin/main` at `709da03` for PR #116. HANDOFF.md was the sole conflict.
The linked worktree metadata was read-only. The resolved merge is staged in a
separate local Git directory that uses the same working files.

Settings > Recap sections manages editions, ordered modules, input bindings,
draft previews and revision rollback. The reader files match the feature tip.
The adapter engine, idempotent newsletter handling and install schema match
main. This reader branch has no install-config flag for recap modules.

All 2,568 API tests passed on disposable PostgreSQL 17.12. All 449 reader tests
passed with one worker, including 17 recap settings tests. The first reader run
had one listing test timeout. Playwright passed at 390px and 1440px against
synthetic HTTP responses. Both typechecks and builds, the API startup smoke
test and all 15 install-config tests passed. Lint recorded 44 warnings and zero
errors. Both docs generators reproduced main. The docs build and link check passed.

Recording the merge in the linked worktree, hosted CI and verification with
the separate recap API implementation remain pending.
