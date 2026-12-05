# Handoff

Local branch release-a/122 integrates copy history from 0cf425e after
release-a/115. The schema keeps the recap block intact, followed by
copy-head and issue-copy. Both the recap tables and the issue-copy child
table are included in account erasure. Copied history preserves live winners
and published issue children. Large copies require explicit acceptance of
reader overflow until the paged reader lands.

The API typecheck and build passed on the pinned toolchain. The listing
reader, combined migration rehearsal and full local checks follow on
release-a/123.
