# Cloud Run supplies this base at deploy time and updates it. The tools
# target receives the current digest as a build arg; do not commit one.
ARG GOOGLE_RUNTIME_IMAGE=europe-west6-docker.pkg.dev/serverless-runtimes/google-24-full/runtimes/nodejs24
# The application layer contains only our standard-library Python code.
# Google owns system Python, Ghostscript, fonts, libseccomp and OS patching.
FROM scratch AS app
ARG RELEASE_SHA
LABEL io.goodbrief.source-revision="${RELEASE_SHA}"
WORKDIR /app
COPY --chown=65532:65532 server.py test_server.py managed_probe.py ./
LABEL io.goodbrief.managed-base="europe-west6-docker.pkg.dev/serverless-runtimes/google-24-full/runtimes/nodejs24" io.goodbrief.image-kind="app"
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8080 HOME=/tmp
USER 65532:65532
CMD ["python3", "server.py"]

FROM ${GOOGLE_RUNTIME_IMAGE} AS tools
WORKDIR /app
COPY --from=app --chown=65532:65532 /app /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8080 HOME=/tmp
USER 65532:65532
RUN python3 -m unittest -v test_server
CMD ["python3", "server.py"]

FROM app AS managed
