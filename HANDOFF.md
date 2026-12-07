# Handoff

Main is at the edition-only recap change (#130) and is deployed.
Recap editions own scheduling, prompt composition, email delivery and widget
placement. Imported Weather and Markets widgets render after the recap text.
Historical digests still display their saved weather and market snapshots.
Episode briefs retain their own settings.

Every account has editions. The operator migration command
(api/src/scripts/migrateLegacyRecaps.ts) previews profiles with zero editions
and applies only a reviewed plan digest. New accounts and a first edition read
provision default editions through the same importer. Disabling the last
edition pauses delivery. The widget repair script remains available.

The reader keeps the Settings tabs, Manage Stories and main-pane classifieds.
