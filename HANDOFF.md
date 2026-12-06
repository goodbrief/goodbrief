# Handoff

The fix/search-articles-full-baseline branch for PR #140 starts at a030e99d.
Main formats derived-year statistics without grouping, skips empty statistic
blocks and uses the default deduplicated Listings total for badges and
classifieds source counts.

The PR adds 15 regression cases for Listings bookmarks, including direct and
legacy tab URLs, Back navigation, pagination and binding discovery. It also
excludes the searching owner's classifieds feeds from the ranked full-text
search results. The upgrade and rollback scripts preserve the function signature
and grants. The API regression covers article text, transcripts and chat across
two owners, then checks rollback and repeated application of the upgrade.

All 15 bookmark cases and the search regression passed locally. The disposable
PostgreSQL 17 database was stopped and removed. Both typechecks passed. Lint
reported zero errors and 42 warnings. The rebase required a handoff rewrite.
Both regression files and the schema and migration changes carried over
unchanged.

Review the schema predicate and reversible migration together after hosted
checks pass on the exact PR head.
