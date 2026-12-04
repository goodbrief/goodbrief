# Handoff

Branch gcp/bucket-settings (issue #30, part of #39) makes the six Cloud
Storage bucket names optional API settings: attachments, imports, parser
inputs, audio, backups and the recovery vault. The new module is
api/src/lib/storageBuckets.ts. Upload, import, parse, playback, backup and
account erasure read it. The Python parser reads the same parser-input
setting. Unset or empty settings keep the previous names, including the
older attachment variables and their lookup order. Invalid names fail closed
with an error naming the setting.

Tests assert the previous bucket for each path by default and cover
overrides. Changing a bucket binding does not move stored objects or saved
audio references. API typecheck, tests (1,738) and build passed locally.
Root tests and build could not start locally because of an SWC cache
permission limit, so check them in CI. The settings and the CORS and IAM
needs are in docs-site self-host/deployment-settings.md.

Next (#39): origins (#32), first-admin command, ingress, database roles,
backup job, time-zone setting, install guide and agent install prompt.
