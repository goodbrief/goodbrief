# Handoff

Branch gcp/phase1-topology-config (issue #28, part of #39) makes the Google
Cloud region, Cloud Tasks queue, recap job name, Scheduler caller identity
and parser service name optional API settings. The new module is
api/src/lib/cloudResources.ts; storyDispatch, recapJobs, the Scheduler token
check and the PDF worker read it. Unset or empty settings keep the previous
values. Invalid values fail closed with an error naming the setting. The
Scheduler, recap job and parser checks remain exact matches.

Tests assert that the defaults produce the previous queue path, job
resource, job self-check, Scheduler email and parser URL decisions, and cover
overrides and invalid values. The settings are documented in
docs-site self-host/deployment-settings.md. No schema, dependency or
layer-sensitive file changes.

Next (#39): bucket names, origins, first-admin command, ingress, database
roles, backup job, time-zone setting, then the install guide and the
coding-agent install prompt.
