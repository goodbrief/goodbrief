---
title: "Identity backups"
description: "Run the Firebase Authentication backup in a Cloud Run job and rehearse recovery with synthetic accounts."
answer: "The scheduled API backup stays enabled by default. A separate Cloud Run job can write the same directory exports and encrypted recovery snapshots with a dedicated service account. Account erasure continues to scrub the mutable directory in the API."
---

## Run the backup job

Use the compiled API image with command `node` and argument `dist/jobs/backup.js` from the API working directory. Configure one task. Set `GCP_PROJECT`, `STORAGE_BUCKET_BACKUPS`, `STORAGE_BUCKET_RECOVERY_VAULT` and `AUTH_RECOVERY_KMS_KEY` to the same resources used by the API. The two buckets must be distinct and private. Use a dedicated software symmetric recovery key separate from the provider-credential key. If the API sets `PROVIDER_KEYS_KMS_KEY`, copy that resource name to the job so it can reject reuse of the same key. The job uses its attached identity and needs no Cloud SQL connection or mounted secrets. [Google Cloud architecture](/self-host/architecture/)

| Identity | Resource | Grant |
| --- | --- | --- |
| `<backup-writer>` | Firebase Authentication project | Custom export role with `firebaseauth.users.get`, `firebaseauth.configs.get` and `firebaseauth.configs.getHashConfig`. [Identity Platform permissions](https://docs.cloud.google.com/identity-platform/docs/access-control) |
| `<backup-writer>` | Mutable backups bucket, objects under `firebase-auth/` | Custom writer role with `storage.objects.create` and `storage.objects.delete`. Both permissions are needed to replace the daily object on a rerun. [Cloud Storage permissions](https://docs.cloud.google.com/storage/docs/access-control/iam-permissions) |
| `<backup-writer>` | Recovery vault bucket | Storage Object Creator (`roles/storage.objectCreator`). Each vault write requires a new object name. |
| `<backup-writer>` | Recovery key | Cloud KMS CryptoKey Encrypter (`roles/cloudkms.cryptoKeyEncrypter`). [Cloud KMS permissions](https://docs.cloud.google.com/kms/docs/encrypt-decrypt) |
| `<backup-scheduler>` | Backup job only | Cloud Run Invoker (`roles/run.invoker`). [Execute a Cloud Run job](https://docs.cloud.google.com/run/docs/execute/jobs) |

Keep the 365-day lifecycle on the mutable bucket and the seven-day lifecycle on the vault. One successful run writes three JSON objects. Names use the UTC date.

| Object | Contents |
| --- | --- |
| Mutable `firebase-auth/<date>.json` | Account directory with UIDs, email verification, disabled status, timestamps and provider names. The API scrubs this copy during erasure. |
| Vault `firebase-auth/<date>/<uuid>.json` | Append-only copy of the same directory bytes. |
| Vault `auth-recovery/<date>/<uuid>.json` | KMS-encrypted native Firebase records and the matching SCRYPT configuration for credential recovery. |

## Switch the schedule

1. Run and verify the job against synthetic accounts first. Check the Cloud Run execution status and completion count. Use a separate recovery identity to verify the three objects.
2. Keep the existing daily time and Scheduler time zone when switching. For a new installation, one example is `15 3 * * *` in `Europe/Zurich`. Pause the old backup trigger and direct a single daily Scheduler trigger to POST to `https://run.googleapis.com/v2/projects/<project>/locations/<region>/jobs/<job>:run` with an OAuth access token for `<backup-scheduler>`. Leave the other Scheduler targets in place.
3. Monitor the **job execution** for success. Scheduler acceptance only starts it. Failure logs name the failed stage. A failed execution can leave earlier objects behind. A rerun replaces the mutable object for that UTC day and appends fresh vault objects. Avoid overlapping executions.
4. After verifying the scheduled job, set `BACKUP_API_ENABLED=false` on the API. An authenticated Scheduler request to `POST /api/admin/backup-users` then returns 404 before exporting anything. Unset, empty and `true` preserve the existing OIDC route, response and database audit. All other values fail closed with an error naming the setting. The job logs to Cloud Logging.
5. Retire the API’s backup-only vault creation, recovery-key encryption and hash-config access. Preserve the API’s account-management permissions and its list, read and rewrite access to the mutable directory for erasure. To roll back, pause the job schedule, restore the API writer grants, re-enable the route and resume its original OIDC trigger.

## Rehearse a restore

Use an isolated source with synthetic accounts and an empty recovery project with sign-in traffic closed. Include a password user and a disabled user. Give a separate `<recovery-operator>` Storage Object Viewer on the source backup buckets, Cloud KMS CryptoKey Decrypter on the source recovery key, and a custom role with `firebaseauth.users.create` and `firebaseauth.users.get` on the recovery project. Keep plaintext, hashes and signer parameters in protected memory and out of command arguments and logs.

1. Select a successful run. Read the directory and the encrypted snapshot from their original object names. Record the source project, UTC date, exact vault object name and generation. The directory is sufficient to check UIDs and status. Password recovery needs the encrypted snapshot.
2. Check the envelope format is `goodbrief-auth-recovery-kms-v1`. For each ciphertext in `chunks`, call KMS decrypt with the original key. Set `additionalAuthenticatedData` to base64 of the UTF-8 bytes of `JSON.stringify([format, sourceProject, originalObjectName, chunks.length, index])`. Use the vault-relative object name and a zero-based index. Decode each returned base64 plaintext chunk, concatenate the bytes in order, then parse the JSON. Stop on any failed chunk.
3. Verify the inner format is `goodbrief-auth-recovery-v1`, the project matches the source, and `user_count` equals the number of distinct `localId` values and records. Compare the synthetic UIDs and flags with the directory. Reconcile later erasures, bans, verification and privilege changes against authoritative records before importing. Hold out accounts whose current status or factor ownership cannot be established.
4. Submit the eligible native `users` records to the recovery project's `projects.accounts.batchCreate` in batches of at most 1,000. Set `hashAlgorithm` to `SCRYPT` and pass the snapshot’s `signerKey`, `saltSeparator`, `rounds` and `memoryCost` from `hash_config`. Use `sanityCheck: true` and `allowOverwrite: false`. Check every per-user error before continuing. [Identity Platform import fields](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/projects.accounts/batchCreate)
5. Verify the password user can sign in with the fixture password, the disabled user is refused, and provider links, claims and UIDs match the intended accounts. Firebase does not export TOTP shared secrets. Keep affected accounts blocked pending identity verification and factor re-enrollment. Before restoring application access, verify the separate Cloud SQL recovery preserves UID ownership, approval, bans and MFA enforcement.

The API test `recovers the native synthetic user records and SCRYPT settings using the original vault path` rehearses snapshot reconstruction offline with a KMS test double. The import and sign-in checks require an isolated Firebase target.
