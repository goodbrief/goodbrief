---
title: "Build the Cloud Run images"
description: "Build and test the GoodBrief API, jobs and parser images with Docker or Cloud Build."
answer: "A public checkout produces three deployable images. The API service and jobs include their runtimes. The private parser contains the application layer that Cloud Run pairs with a Google-managed base."
---

| Workload | Image | Command and arguments |
| --- | --- | --- |
| API service | `api` | `node dist/index.js` (default) |
| Recap job | `tools` | `node dist/scripts/runRecapJob.js` (default) |
| Identity backup job | `tools` | `node dist/jobs/backup.js` |
| One-time first admin | `tools` | `node dist/scripts/promoteFirstAdmin.js --uid <firebase-uid>` |
| Fresh database setup | `tools` | `psql -X -d example_database -v owner_role=example_owner -v runtime_role=example_runtime -f tools/db/roles.sql` |
| Private parser service | `parser` | `python3 server.py` (default), with the regional managed base below |

The working directory is `/app`. For a job override, set the Cloud Run command to the first word and pass each remaining word as a separate argument. Give each workload its own identity and connection settings. Use the operator connection for database setup and the limited runtime role for the API and recap job. Firebase Hosting serves the reader’s static build. [Architecture](/self-host/architecture/) · [Database roles](/self-host/database-roles/) · [First admin](/self-host/first-admin-and-mail/) · [Backups](/self-host/identity-backups/)

## Build locally

Run these commands from the root of a clean public clone using a Linux/amd64 Docker builder. Replace `REGION`, `PROJECT_ID` and `REPOSITORY` with your region, project and Docker repository in Artifact Registry. Tag each image with the source commit.

```sh
export DOCKER_BUILDKIT=1
REGION=REGION
PROJECT_ID=PROJECT_ID
REPOSITORY=REPOSITORY
PREFIX="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPOSITORY}"
TAG=$(git rev-parse HEAD)
PARSER_BASE="${REGION}-docker.pkg.dev/serverless-runtimes/google-24-full/runtimes/nodejs24"
```

Choose Google’s full Node.js 24 stack for the parser. It provides system Python, Ghostscript, fonts and libseccomp. Resolve the public base to a digest so that the tools test runs against a known version. For Cloud Run, select `$PARSER_BASE` as the managed base for the `parser` image so Google can update the underlying runtime. [Cloud Run base image updates](https://docs.cloud.google.com/run/docs/configuring/services/automatic-base-image-updates)

```sh
docker pull --platform linux/amd64 "$PARSER_BASE"
GOOGLE_RUNTIME_IMAGE=$(docker image inspect --format '{{index .RepoDigests 0}}' "$PARSER_BASE")
docker build --platform linux/amd64 -f infra/images/api/Dockerfile --target app -t "$PREFIX/api:$TAG" .
docker build --platform linux/amd64 -f infra/images/api/Dockerfile --target tools -t "$PREFIX/tools:$TAG" .
docker build --platform linux/amd64 -f infra/images/parser/Dockerfile --target tools \
  --build-arg GOOGLE_RUNTIME_IMAGE="$GOOGLE_RUNTIME_IMAGE" -t parser-tools .
docker run --platform linux/amd64 --rm --network none parser-tools
docker build --platform linux/amd64 -f infra/images/parser/Dockerfile --target managed \
  --build-arg GOOGLE_RUNTIME_IMAGE="$GOOGLE_RUNTIME_IMAGE" -t "$PREFIX/parser:$TAG" .
docker run --platform linux/amd64 --rm --network none "$PREFIX/api:$TAG" node dist/scripts/startupImportSmoke.js
docker run --platform linux/amd64 --rm --network none "$PREFIX/tools:$TAG" node dist/scripts/startupImportSmoke.js
```

The API recipe pins Node and PostgreSQL by digest. Both API targets use the same compiled code and patched production dependencies. Only the tools image includes the PostgreSQL client and schema inputs. The parser tools image runs the unit tests locally. The `managed` target contains only the parser application.

## Build in your Google Cloud project

Use an existing Artifact Registry repository and a Cloud Build identity that can write images there. Save this example as `images.yaml` outside the checkout. The build publishes the three tagged images after the parser tests pass.

```yaml
steps:
  - name: gcr.io/cloud-builders/docker@sha256:3aec31447a9396fe31802f3fcc2f12ce5898070fc501bb6a2b91932d6686b8b0
    env: ['DOCKER_BUILDKIT=1']
    entrypoint: bash
    args:
      - -ec
      - |
        docker build -f infra/images/api/Dockerfile --target app -t "${_PREFIX}/api:${_TAG}" .
        docker build -f infra/images/api/Dockerfile --target tools -t "${_PREFIX}/tools:${_TAG}" .
        docker build -f infra/images/parser/Dockerfile --target tools \
          --build-arg GOOGLE_RUNTIME_IMAGE="${_BASE}" -t parser-tools .
        docker run --rm --network none parser-tools
        docker build -f infra/images/parser/Dockerfile --target managed \
          --build-arg GOOGLE_RUNTIME_IMAGE="${_BASE}" -t "${_PREFIX}/parser:${_TAG}" .
images:
  - '${_PREFIX}/api:${_TAG}'
  - '${_PREFIX}/tools:${_TAG}'
  - '${_PREFIX}/parser:${_TAG}'
```

Submit the public commit selected above. For a cloud-only build, set `GOOGLE_RUNTIME_IMAGE` to `$PARSER_BASE@sha256:<digest>` using the digest shown in the regional runtime registry. Cloud Build reports the digest of each published image. Use those digests when selecting the images for Cloud Run. [Cloud Build submit reference](https://docs.cloud.google.com/sdk/gcloud/reference/builds/submit) · [Self-host setup tracker](https://github.com/goodbrief/goodbrief/issues/39)

```sh
gcloud builds submit https://github.com/goodbrief/goodbrief \
  --git-source-revision="$TAG" --project="$PROJECT_ID" --region="$REGION" \
  --config=/path/to/images.yaml \
  --substitutions="_PREFIX=$PREFIX,_TAG=$TAG,_BASE=$GOOGLE_RUNTIME_IMAGE"
```
