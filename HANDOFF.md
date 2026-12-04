# Handoff

The audit hardening batch preserves raw inbound email and changes only what
enters operational logs. Webhook signature checks and source processing are
unchanged. Scheduler ID tokens are verified with Google's library and public
signing keys, without sending bearer tokens to a tokeninfo endpoint.

Authentication recovery snapshots now require a separate KMS key. The
encryption path is fail-closed; old snapshots need the explicit legacy
recovery path. Saved provider keys can require authenticated envelopes after
a successful legacy-value check. The strict setting is optional for upgrades;
see docs/provider-key-encryption.md.

Regression tests cover these paths with synthetic inputs. Review exact-head
CI and both commit identities before merging. Keep protected main rules
active. No schema or dependency changes are included.

The marketing assets live under site/; the application has no copy of the
landing page. GoodBrief targets Google Cloud only. Docker Compose and Render are no longer planned; a guided Google Cloud setup is being documented.
