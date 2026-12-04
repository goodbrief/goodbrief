# Handoff

Main serves podcast audio through owner-bound episode capabilities with HEAD
and byte ranges. Feed URLs and episode GUIDs remain stable. Synthetic tests
cover audio ranges, authorization and token replacement.

The credential-hardening branch adds an opt-in storage check for encrypted
provider keys. Normal reads reject plaintext when enabled; the operator
migration can still verify and convert legacy records. Decoded preferences
are reused without a second decrypt. See docs/provider-key-encryption.md.
Keep the flag off until migration verification reports no legacy values.
Regression tests exercise the strict boundary, migration and decoded reads.

The landing headline adjustment is on main and was checked at five viewport
widths. The demo still needs same-origin scripts; without them the first
step stays static. Publishing the landing is a separate operator step.

Open: finish the neutral merge workflow and review the security PRs after
CI. Self-hosting with Docker Compose is still planned, not built.
