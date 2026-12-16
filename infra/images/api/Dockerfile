FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS node-base

FROM node-base AS manifests
WORKDIR /source
COPY scripts/check-toolchain.mjs scripts/dependency-policy.mjs scripts/
COPY security/dependency-policy.json security/
COPY api/package.json api/package-lock.json api/
RUN node scripts/check-toolchain.mjs && node scripts/dependency-policy.mjs api
WORKDIR /source/api

FROM manifests AS build
RUN npm ci --ignore-scripts
COPY api/tsconfig.json ./
COPY api/src/ src/
RUN npm run build

FROM manifests AS dependencies
RUN npm ci --ignore-scripts --omit=dev --omit=optional
COPY api/scripts/patch-storage-transport.mjs scripts/
RUN node scripts/patch-storage-transport.mjs --apply

FROM node-base AS app
WORKDIR /app
COPY --from=dependencies /source/api/package*.json ./
COPY --from=dependencies /source/api/node_modules node_modules/
COPY --from=build /source/api/dist dist/
ENV NODE_ENV=production
USER 65532:65532
CMD ["node", "dist/index.js"]

# Use the CI PostgreSQL image for its matching psql binary and libraries.
FROM postgres:15@sha256:baa22e6286bf832cb147b8bb5aa9d8bc999846d69c21d11bf63f58fbeed1fa48 AS tools
WORKDIR /app
COPY --from=node-base /usr/local/bin/node /usr/local/bin/node
COPY --from=app /app ./
COPY tools/db/roles.sql tools/db/
COPY tools/db/seeds/recap-pronunciations.sql tools/db/seeds/
COPY tools/dev/schema.sql tools/dev/
ENV NODE_ENV=production
USER 65532:65532
ENTRYPOINT []
CMD ["node", "dist/scripts/runRecapJob.js"]
