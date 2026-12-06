# Handoff

Branch chore/settings-remove-source-link-tabs is PR #133, stacked on
PR #135 at 0c7a5c5 on feat/listing-chip-scroll. The Settings changes
are one commit above that checkpoint.

Sources removes link-only tabs and the duplicate story charts view.
Manage sources and Manage Stories share the Settings workspace.
Retired source URLs resolve to Manage sources, and Source processing
keeps the global podcast transcription form. Shared segmented tabs
preserve panel URLs, browser history and mobile navigation.

Edit edition opens the selected edition's form. Preview and Version
history use matching outline buttons. Source health uses matching
styles for peer actions. Embedded editors and workspace pages drop
repeated headings.

TabsList overflow lives once in the shared tabs component from the
#135 base. The listings title-focus fix is in that base. All Stories
keeps the base's feed width assertion, which excludes the tablist.
Recap tests cover the markets placement default, edition editing,
section headings and preview and history styling.

Local lint, typecheck and build passed on the previous stacked head.
Hosted CI verifies this rebased head.
