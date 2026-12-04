ARG GOOGLE_RUNTIME_IMAGE
FROM scratch AS app
WORKDIR /app
COPY parser/server.py ./
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8080 HOME=/tmp
USER 65532:65532
CMD ["python3", "server.py"]

# Exercise Google's PDF engine and the child sandbox on the selected base.
FROM ${GOOGLE_RUNTIME_IMAGE} AS tools
WORKDIR /app
COPY --from=app /app/server.py ./
COPY parser/test_server.py parser/managed_probe.py ./
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8080 HOME=/tmp
USER 65532:65532
ENTRYPOINT []
CMD ["python3", "-m", "unittest", "-v", "test_server"]

# Cloud Run supplies the managed base beneath the application layer.
FROM app AS managed
