# Saved provider credentials

GoodBrief stores provider keys in authenticated AES-256-GCM envelopes. A
fresh data key is wrapped by Cloud KMS. Both operations bind the record to
its owner and field, so copying an envelope to another slot or account
does not work. Keep the configured KMS key accessible to the runtime, and
retain versions needed by backups.

After an operator migration, verify that every saved credential can be
opened and that no legacy plaintext values remain. Then set
`REQUIRE_ENCRYPTED_PROVIDER_KEYS=true` for each API or job process that
reads provider credentials. This setting does not change stored data. It
rejects plaintext values at the storage boundary even if injected by a
database write or inherited from an old backup. Upgrade existing installs
without setting the flag until verification passes.

After restoring an old backup, migrate and cold-verify in an isolated
recovery environment before enabling service traffic. The operator
migration can read legacy fields even when the runtime flag is enabled.
Neither verification nor migration needs to expose credential values.
