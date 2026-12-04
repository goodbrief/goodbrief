# Handoff

Main carries the phase-2 Google Cloud work for #39, the install guide
(#37), the coding-agent install prompt (#38), and the preferences key
save fix (#70).

Resource names, storage buckets, origins, first admin, ingress, database
roles, backups and time zone remain as documented in the docs-site
self-host pages. Install config, image recipes (#31), the 14-step
install guide and the install prompt are on main.

#70 changes PATCH /api/auth/preferences so api_keys and the newsletter
Resend key are edited per field against the current profile row.
Omission and the saved-key marker keep stored values. A replacement is
encrypted. Null or empty string removes only the named member, including
its ciphertext. Settings sends explicit clears for previously saved
keys, and clearing Bright Data also clears its zone. Sparse onboarding
requests no longer delete unrelated keys or tier and zone settings. The
sender placeholders in the layer-sensitive auth route were left
unchanged.

This is not a release. Next: a rehearsal of the install guide on a new
project, and the adapter-port work already in progress.
