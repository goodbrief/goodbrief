# Handoff

Branch fix/preferences-known-keys starts from main 1808d68. PATCH
/api/auth/preferences now filters top-level keys against one allowlist
in api/src/lib/settingsFields.ts derived from settingsGroups plus
api_keys, expected_version, last_seen_digest_id and byok_only, silently
dropping unknown top-level keys without writing.

Removed in the same change: the legacy recaps and recap_extras write
guard in api/src/lib/preferenceFields.ts, the read strip in
api/src/lib/keySettings.ts, and their dead UserPreferences fields in
api/src/lib/userPreferences.ts, now that stored data no longer has
those keys. Grouped routes, MCP additionalProperties:false schemas,
edition-preference checks, widget validation, api_keys handling and
version fencing stay unchanged.

Carried state: legacy recap import and dead adapter hooks (recapRules,
suppliedPhotos, UI legacyRecap) are removed; API adapterRecaps stays
for defaults and labels; set-based listing re-pin migration is at
tools/db/migrations/adapter-listing-repin-fast.up.sql; site/ is the
only marketing-page source with a hashed landing.js URL; enterprise
interest form and Markdown link checks are in tree.

No public issues are open. #152 closed as completed; #39 (self-host
install on a separate project) was closed as not planned on
7 December 2026.

Remaining work: open the PR for fix/preferences-known-keys, wait for
CI, and land via an approved identity-preserving merge path.

This checkpoint describes code and CI state. It is not a release instruction.
