# Handoff

Main is at 2de87bf. It removes the legacy recap import: a new account
gets the default morning and evening editions from
api/src/recapModules/defaults.ts, and the converter, the import-legacy
endpoint, migrateLegacyRecaps, prompt-diff and the migration doc are
gone. It also removes the dead adapter hooks recapRules,
suppliedPhotos and the frontend legacyRecap, so adapters no longer
accept them. The API adapter field recap (adapterRecaps) has no
implementer here but still feeds default prompts, models, the TTS
intro and two labels, so it stays.

Kept on purpose: the guards in api/src/lib/preferenceFields.ts and
keySettings.ts that reject or strip the stale recaps and recap_extras
preference keys, and their types, until a data migration clears the
stored keys. Then remove the guards in the same PR.

Carried state: set-based listing re-pin with operator migration
tools/db/migrations/adapter-listing-repin-fast.up.sql; site/ is the
only marketing-page source with a hashed landing.js URL; the
enterprise-interest form and Markdown link checks are in tree.

No public issues are open. #152 closed as completed; #39 (self-host
install on a separate project) was closed as not planned on
7 December 2026.

This checkpoint describes main. It is not a release instruction.
