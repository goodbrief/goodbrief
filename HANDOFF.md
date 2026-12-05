# Handoff

The feat/settings-ia worktree has uncommitted reader and documentation changes on 85c1bd8, stacked on feat/recap-modules-ui.

Settings now groups controls by task in eight categories. Edition, audio and schedule settings live in Recaps. The sidebar links to the shared weather and watchlist editors. Legacy URLs resolve before editor selection, retaining the requested control and reader context. Administration checks the role before loading its tools.

The split preference pages save changed fields. Versioned edits carry the expected version. Legacy replacement groups still use the existing endpoints. Shared recap and episode saves reapply edits to the newest stored group. The source-review and cleanup editors reread the companion value required by their endpoint. Model presets now link to separately owned billing and fallback settings.

Local lint passed with 42 warnings and zero errors. Root and API typechecks and builds passed. All 501 reader tests passed in 92 files. Offline Chromium passed at 390px and 1440px. The docs build produced 187 pages and the link checker validated 39,200 references. The whitespace check passed.

Hosted CI and full integration with the parallel settings API remain pending. Atomic field-level writes for legacy replacement groups require API support.
