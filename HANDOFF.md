# Handoff

Branch fix/passkey-removal starts at 2abb63d on origin/main. This local
checkpoint covers passkey removal and operator recovery.

Settings require a registered passkey when it is the only strong method.
Trusted authenticator users can verify with a password and code. Firebase
enrollment uses its own password proof in memory. Cancelling setup preserves
the reader session. A removal denial stays visible across a gate recheck.
Successful removal updates the list and explains the required sign-in.

Factor writes check revocation, recency and factor trust under the account
lock. Preauthorized TOTP completion still consumes its single-use ticket.
The recovery gate uses session method availability and links to the
Lost passkey recovery guide. The operator CLI clears one profile’s factors
and challenges, verifies Firebase unenrollment and revokes refresh tokens
before committing the database changes. It requires explicit confirmation.

Both typechecks and builds passed. Lint reported warnings only. All 417
reader tests and 2,455 API tests passed, including PostgreSQL integration.
Playwright exercised registration, the recovery gate, cancelled TOTP setup,
passkey removal and the next password sign-in at 1440 and 390 pixels.
The docs build and rendered link check passed. Docker image jobs still
need CI. Publication and PR creation remain with the coordinator.
