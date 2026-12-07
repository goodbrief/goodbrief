# Handoff

Branch fix/listing-label-and-fallback-dedup starts at f2c7b83f.
The shared listing card uses a subtitle's declared monthYear parser to
render a valid stored month label as MM/YYYY. The parser supplies the
prefix and month rules. Malformed labels retain their display text.
This works for previously stored cards and leaves the typed values intact.

A listing definition can set view.listing.dedup.fallbackKey alongside its
existing dedupByFields step. Either complete tuple can connect rows.
The secondary tuple accepts stored field names and normalizeText steps,
so it can read older observations that lack a derived text field.
A row with two incomplete keys stays separate. The preview and paged
reader follow the connections before applying the existing date rule.
Reader counts and statistics use the same grouping as the grid.
Record identity and link resolution continue to use the ingestion rules.

Both application suites, typechecks and builds passed locally, including
the reader tests against disposable PostgreSQL. Lint passed with warnings.
Browser checks covered the listing toggle and month subtitles at desktop
and mobile widths. The next gate for this checkpoint is pull request CI
and review before fast-forward landing.
