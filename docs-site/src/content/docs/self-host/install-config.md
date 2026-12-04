---
title: "How do I keep my installation's settings in one config?"
description: "Validate installation identifiers and Secret Manager references and render environment settings for each GoodBrief component."
answer: "Keep identifiers and Secret Manager references in the store you choose. GoodBrief’s install-config tool reads them from the environment or a dotenv file, checks them against the installation contract and prints the settings for each component."
---

Use identifiers only, with secrets only as Secret Manager references. A private file in your own repository, Google Cloud Parameter Manager with Secret Manager references, or a Cloud Run environment can supply the same setting names. The tool runs offline from a checkout with the repository’s Node version. Each service continues to read its existing environment and secret bindings.

Start with `config/install.example.env`. The contract in `config/install.schema.json` lists each setting’s components, accepted form and hosted default. Each default matches the reference installation’s current behaviour. Settings with no default stay absent. For example, the hosted API requires an explicit `API_BASE_URL` at startup. Firebase needs the installation’s project identifier, the database needs a connection and mail settings apply when mail is used. Validation checks the supplied settings. Use the component guides to determine which bindings your installation needs. [Google Cloud architecture](/self-host/architecture/)

## Check and inspect settings

Run these commands from the repository root. Omit `--env-file` to use exported environment variables. When supplied, the file is the sole input. It accepts one assignment per line, quotes and `#` comments. Empty values count as unset.

```sh
node scripts/install-config.mjs validate --env-file config/install.example.env
node scripts/install-config.mjs print --env-file config/install.example.env
node scripts/install-config.mjs render --component api --env-file config/install.example.env
```

`validate` exits unsuccessfully and names the affected settings if a value is invalid. It warns about unrecognized installation names. `print` shows configured identifiers, references and defaults. Its destinations show the actual buckets and origins where historical fallbacks differ. For example, an unset imports binding leaves proxy uploads in the notes bucket. The reader’s same-origin request default and its fallback security-header destination also differ. [Deployment settings](/self-host/deployment-settings/)

## Render a component’s environment

Choose `api`, `recap-job`, `parser`, `reader-build` or `backup-job`. The output contains explicit assignments for that component. Omitted settings retain runtime fallback and legacy lookup behaviour. Use the assignments as dotenv data. Supply reader settings at build time and service settings to the corresponding workload.

The example selects `API_INGRESS=load-balancer` on the API and supplies its public HTTPS origin in `API_BASE_URL`. An unset or empty `API_INGRESS` keeps the existing `edge-worker` mode. [Reader and API ingress](/self-host/reader-and-api-ingress/)

Set `SCHEDULE_TIME_ZONE` for the API and recap job and `VITE_SCHEDULE_TIME_ZONE` for the reader build. Each defaults independently to `Europe/Zurich`. To change the schedule, use the same named IANA time zone in both settings and on the Cloud Scheduler jobs. [Scheduling time zone](/self-host/scheduling-time-zone/)

A reference such as `projects/your-project-id/secrets/example-database/versions/1` identifies a Secret Manager version. Rendered comments identify each binding. Configure the workload to inject the database credential into the named environment variable or mount a service secret at `/etc/goodbrief-secrets/<NAME>/value`. Reference fields belong to this offline contract. The tool has no access to secret material. Firebase’s `VITE_FIREBASE_API_KEY` is a public web client identifier visible in the browser bundle.

Local emulator settings, test connections, platform variables and recap execution inputs are described separately in the schema. [Google Cloud setup tracker](https://github.com/goodbrief/goodbrief/issues/39)
