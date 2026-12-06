# Handoff

Branch fix/restore-classifieds-sidebar starts at public main 4ffe7555.
The sidebar registry now supplies a Classifieds section independently of
any newsletter view. The homegate and classifieds subtypes share a section
for newsletter and crawler feeds. Saved navigation order and visibility
still apply. Other newsletter adapters retain their own sidebar controls.

Selecting a Classifieds feed sets the feed and listings fields together.
Feed-only links can still discover an existing listings binding for either
subtype. The section gear opens the newsletter manager. The change uses
the existing inline reader and requires no API or schema changes.

The Stories gear resolves to Sources / Manage Stories. Settings page tabs
read their selection from the URL. Only activating a different tab button
navigates. Focus, horizontal scrolling and an uncompleted mouse press
preserve the selected page. Source processing retains its podcast form.

Local checks used the pinned Node and npm versions. The frontend suite
passed 536 tests with five skipped. The API suite passed 2,022 tests with
670 database-dependent tests skipped locally. Both workspaces passed
typecheck and build. Frontend lint and the API startup smoke passed.
Offline Playwright exercised both subtypes, Stories, keyboard activation
and browser Back at widths of 1280 and 390 pixels.
Hosted checks cover the disposable-database suites. Review before merge.
