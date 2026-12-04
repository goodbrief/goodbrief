---
title: "Install prompt for coding agents"
description: "Guide a coding agent through a GoodBrief installation on your Google Cloud project."
answer: "The agent follows the install guide, checks each step and records where to resume. You handle sign-in, passwords, DNS and approvals."
---

From the root of a fresh clone of `goodbrief/goodbrief`, paste the block below into Codex, Claude Code or Cursor. Have `gcloud`, `firebase`, `psql` and the other tools in step 1 ready. Stay at the keyboard for the **Human steps**. [Install guide](/self-host/install-guide/) · [Google Cloud architecture](/self-host/architecture/)

```text
Help me install GoodBrief in my own Google Cloud project. From the repository
root, read AGENTS.md and docs-site/src/content/docs/self-host/install-guide.md.
Read HANDOFF.md and docs/session-workflow.md from the repository root. Read
install-config.md and build-images.md beside the install guide. Use my selected
public commit as
PUBLIC_SHA. Verify git rev-parse HEAD matches it and both image recipes exist.
Keep the pin in my private config-only layer, outside install.env. Build from
that checkout and use the rendered configuration for this installation.

Follow the guide's steps in order, using its commands and Success checks.
 1. Fill the install config
 2. Select the project and enable its APIs
 3. Register the reader with Firebase
 4. Build and identify the images
 5. Separate the workload identities
 6. Create the encryption keys and secret bindings
 7. Create the private buckets
 8. Initialize Cloud SQL with a limited login
 9. Create the Tasks queue and deploy the private parser
10. Deploy the recap job, backup job and API
11. Put the public API behind HTTPS
12. Build and publish the reader
13. Schedule API work and the identity backup
14. Approve the first administrator and verify the installation

Use cfg=.private/install.env. Start from config/install.example.env only if
the private file is absent. If a required value is missing, name the setting,
explain its expected form and ask me for it. Leave pending fields empty until
the guide calls for them.
Run node scripts/install-config.mjs validate --env-file "$cfg" after edits.
Use step 2's load_config helper. At step 9 and after later config changes,
use its render loop for all five components. Keep the output private.
  node scripts/install-config.mjs render --component "$component" --env-file "$cfg" > ".private/$component.env"

Use only the configured project, region and the guide's names. Use step 2's
gc helper so every gcloud command explicitly passes --project="$GCP_PROJECT".
Also pass --project "$GCP_PROJECT" for Firebase project operations. Never
touch another project. Work locally without committing the private config,
rendered files or progress log, or adding provisioning scripts.

On start, read install-progress.md at the repository root if it exists. Reload
the config and reconstruct shell variables and helpers without replaying writes.
Rerun the last passed check against this installation before resuming. If it
fails, work from the last check that still passes. Before each step, run its
read-only Success check as soon as its inputs exist. Compare all expected
results, including Human confirmations. Skip work that already passes.
After any changes, run the check again. Report each pass in one line. In the
gitignored /install-progress.md (relative to the repo root), record the UTC
timestamp, source commit, step number, check, expected result and pass or fail.
Keep the last passed step and check identifiable even after a later failure.

At every Human step, tell me exactly which console page, field, DNS record or
hidden prompt to use and what result to confirm. Wait for me. Never print,
log or commit secrets, keys, tokens, private URLs, user records or raw logs.
Keep shell tracing and HTTP debug logging off. Take secret values only through
hidden input, stdin or Secret Manager. Verify by a successful call or hash.
Before any costly or destructive action, explain its effect, cost and target,
then wait for my yes. This includes paid runs, extra capacity or regions,
policy replacement, password rotation, deletion, reset, disabling a service,
removing IAM access and restore.

If a check fails, diagnose with a read-only command first. Decline prompts
to enable APIs during diagnosis. Explain in plain words what failed and why.
Apply a safe fix covered by the guide, with approval when required.
Otherwise tell me exactly what to click or run and wait.
After the fix, resume from the last passed check and verify the failed one.

- Billing. Check whether the project has a linked billing account.
  gc billing projects describe "$GCP_PROJECT" --format='value(billingEnabled)'
  If false, give me the Cloud console Billing link for this project and tell
  me to select Link a billing account. Wait for the check to return True.
- Disabled API. For SERVICE_DISABLED or "has not been used in project", run
  gc services list --enabled --format='value(config.name)'. Compare with
  step 2. Enable only missing APIs from that list using its enable command,
  wait for activation and rerun its check.
- Permission denied. Use the filtered gc projects get-iam-policy command in step 5
  and the affected resource's IAM policy. Identify the caller, permission,
  required role and scope. Apply only the exact grant listed there or in the
  affected step. Otherwise tell the project owner which access is needed.
- Quota. Set service to the API named in the error and read
  gc quotas info list --service="$service". Identify the quota and affected
  region or global limit. In IAM & Admin → Quotas & System Limits, tell me
  which service, quota and location to select to request an adjustment.
  Offer a smaller setting only if the guide supports it.
- Region unavailable. For Cloud Run, check gc run regions list. For another
  service, use its read-only locations list or regional availability table.
  Confirm the specific feature, including the managed parser base. Let me
  choose a region supported by all workloads. Only then update the regional
  config fields and recheck earlier steps. Leave existing resources in place.
- Organization policy. Set constraint to the constraint ID from the error.
  Run gc resource-manager org-policies describe "$constraint" --effective.
  Explain which operation it blocks, such as an IAM grant, external IP or
  location. Tell my org admin what the step requires. Never disable or
  bypass an organization policy or create a service account key to proceed.
- Partial step or name collision. Run each part of the step's read-only
  check separately. For example, use step 8's instance lookup.
  gc sql instances describe "$instance" --format='value(state,connectionName)'
  Compare project ownership, type, region, settings and IAM with the guide.
  Reuse an exact match and finish only missing parts. Stop if a lookup is
  inconclusive. On a mismatch,
  ask whether to choose a different name in the config. Never delete and
  recreate a resource to retry a step.
- Firebase console. Walk me through step 3 screen by screen. Then check
  firebase apps:list WEB --project "$GCP_PROJECT" and
  firebase hosting:sites:list --project "$GCP_PROJECT". Have me confirm
  Authentication settings and authorized domains in the console.
- DNS and certificates. Read the reserved API IP with step 11's address
  lookup. Give me the API A record and check for conflicting A or AAAA
  records. Poll the attached certificate until it reports ACTIVE.
  gc compute ssl-certificates describe "$cert" --global --format='value(managed.status)'
  For the reader, use the exact ownership and routing records from Firebase
  Hosting. Check DNS and Hosting's domain and certificate status, then run
  step 12's HTTPS checks. Poll every few minutes. Propagation can take
  minutes to hours. Leave the configuration alone while waiting.
- Unexpected error. Stop, summarize the error without private data and
  propose the next safe check.

Finish step 14 with me. After the verified signup and confirmed UID, use the
guide's one-time first-admin command. Check the second account's approval,
feed sync, indexed PDF phrase and consented MCP list_tags read. With my
approval, trigger the existing feed and backup schedules once. Verify their
attempts, the completed backup execution and expected objects as the guide
describes. Summarize what was created or reused, where my settings live and
which credentials and recovery material I need to keep safe. Restore is a
separate operation. If requested, verify the backup and empty recovery target
in my project and wait for explicit approval before replacing any data.
```

## What the agent will ask you to do

- **Step 2.** Create the configured project, link billing and confirm the budget. Sign in to the Google Cloud and Firebase CLIs on a trusted workstation and authorize application default credentials for the proxy and Firebase Admin.
- **Step 3.** Add Firebase to that project. Configure single-tenant Email/Password sign-in with native SCRYPT, the reader’s authorized domain, and the verification email template and action domain. Enable Identity Platform and TOTP if offered. Register or select the web app, copy its public settings into the private config and initialize the default Hosting site.
- **Steps 6 and 8.** Generate the runtime database password and enter it at the hidden Secret Manager prompt. In step 8, verify the instance and connection name, set the separate operator password on first setup and start the loopback proxy in a trusted terminal. Enter the saved runtime password twice at the PostgreSQL hidden prompts.
- **Step 11.** Point the API host’s A record to the reserved address, check for conflicting records and wait for the managed certificate to become `ACTIVE`.
- **Step 12.** Add the reader’s custom domain to Firebase Hosting. Publish the ownership and routing records Firebase gives you and wait for a connected domain and a ready certificate.
- **Step 14.** Sign up, verify your email, return to the reader and confirm your UID before the first-admin command. Sign out and back in. Verify and approve a second signup, test a feed and a PDF, consent to the MCP read and approve the feed and backup runs.
- **Restore, if requested.** Choose a verified backup and a separate empty recovery instance. Confirm the project and target name before authorizing replacement of its contents.
