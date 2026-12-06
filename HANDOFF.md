# Handoff

Branch feat/remove-legacy-recap-path is stacked on current main at b5ace87.
Recap editions own scheduling, prompt composition, email delivery and widget
placement. Historical digests still display their saved weather and market
snapshots. Episode briefs retain their own settings.

The reader keeps the Settings tabs, Manage Stories and main-pane classifieds.
Schedules list the saved editions. Test generation uses the selected edition.

Local typechecks, builds, API and reader suites, documentation and install
configuration checks passed. Lint passed with warnings. Desktop and mobile
browser checks covered edition edits, schedules, historical digests and the
Listings dashboard. Hosted CI and merge are pending.

Run the candidate migration job before deploying the edition-only API or
recap worker. Pause profile creation and legacy settings edits for the final
review and cutover. Apply the reviewed plan and require a fresh empty dry run.
