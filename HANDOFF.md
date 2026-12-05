# Handoff

State of main after the signup migration hardening.

- Signup decision tokens are stored as digests. Both migrations
  (`tools/db/migrations/signup-decision-tokens.*`) keep column and data steps
  strict and transactional. Index creation tolerates a missing schema CREATE
  privilege and prints a notice; the runbook gives the one-line statement for a
  privileged role afterwards.
- Edge Worker rate limits are configured per route and the reader sets one-year
  HSTS without preload.
- Commit identities are checked by `scripts/scan/scan.py` against
  `security/commit-identities.json`, in CI and in
  `scripts/check-ff-landing.sh`. Land PRs only as fast-forwards of green heads.
- Passkey management keeps sessions through factor changes and has an operator
  recovery command.

Next: none queued in this repo. Check open issues for the task list. Run both
typechecks, the API suite against PostgreSQL and the scan checks before landing.
