# Saved provider credentials

GoodBrief stores provider keys in authenticated AES-256-GCM envelopes. A
fresh data key is wrapped by Cloud KMS. Both operations bind the record to
its owner and field, so copying an envelope to another slot or account
does not work. Keep the configured KMS key accessible to the runtime, and
retain versions needed by backups.

## Operator migration command

After running `npm run build` in `api/`, verify or migrate stored provider
credentials with the configured database settings and `PROVIDER_KEYS_KMS_KEY`:

```sh
PROVIDER_KEY_MIGRATION_MODE=verify node dist/scripts/migrateProviderKeys.js
PROVIDER_KEY_MIGRATION_MODE=apply node dist/scripts/migrateProviderKeys.js
```

`PROVIDER_KEY_MIGRATION_MODE` must be `verify` or `apply`. `verify` is
read-only: it opens every encrypted envelope, counts any leftover legacy
plaintext values, prints JSON counts only, and exits nonzero if any legacy
values remain. `apply` runs the reversible migration of leftover plaintext
credentials into KMS-wrapped envelopes while leaving non-credential settings
unchanged, then prints JSON counts only. Run `verify` again after `apply` to
confirm `legacy` is zero.

Set `REQUIRE_ENCRYPTED_PROVIDER_KEYS=true` for each API or job process that
reads provider credentials only after verification passes. This setting does
not change stored data. It rejects plaintext values at the storage boundary
even if injected by a database write or inherited from an old backup. Upgrade
existing installs without setting the flag until verification passes.

After restoring an old backup, migrate and cold-verify in an isolated
recovery environment before enabling service traffic. The operator
migration can read legacy fields even when the runtime flag is enabled.
Neither verification nor migration needs to expose credential values.
