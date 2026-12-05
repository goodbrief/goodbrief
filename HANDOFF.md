# Handoff

Local branch release-a/115 carries the canonical history-copy change from
d5ee349 on public base 235ff1b. Each copied observation verifies its mapped
link against its own listing identity. Replay, projection and rollback retain
that verification. The API typecheck and build passed on the pinned toolchain.
Copy-history merging and listing pagination follow in the next two commits.
