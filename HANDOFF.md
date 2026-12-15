# Handoff

Branch `fix/recap-audio-signed-redirect` sits on `dee6b11` (#180) and addresses #181.

What changed: `GET` and `HEAD /api/podcast/audio/:digestId/:proof` in `api/src/routes/podcast.ts` now return `302` with a one-hour V4 signed Cloud Storage read URL from `signRecapAudioUrl` in `api/src/lib/recapAudioStorage.ts` (`responseType` pinned to `recapAudioMime(key)`), keeping private no-store headers on the redirect. Existing route checks stay in order before signing, signing errors return `503` with a fixed bounded warning, and the streaming/range path (`serveRecapAudioObject`, `recapAudioRange`) is removed. Feed XML, enclosure URLs, proof verification, and the `@example.com` placeholder in `podcast.ts` are unchanged. Unit and route tests cover V4 options, offline V4 signing, redirects, rejected paths without signing, signing failures, and no signed-URL logging. Architecture, deployment-settings, and changelog docs are updated.

Verified: API typecheck, build, non-database Vitest suites, root ESLint, markdown link check, recap module check, and outgoing privacy/secret scans pass. Database integration tests were skipped locally without PostgreSQL and need CI.

Decisions: one-hour V4 TTL matches `routes/storage.ts` for ranged playback, with one redirect path and no streaming fallback.

Remaining work: open the PR and run full CI. Before release, the release preparer must confirm the API runtime identity can sign URLs.

This checkpoint describes code and CI state. It is not a release instruction.
