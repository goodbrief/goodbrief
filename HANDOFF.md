# Handoff

Draft PR #136 on feat/classifieds-manage includes main at f604893. This
reconciles the landed #134 with the identical service tree at 85fcd3d.
The filter fix is ab3039d.

Listings render the bordered filter row only when chips, primary controls,
a deduplication label or advanced controls are present. The regression
covers a filterless model and a model with an advanced filter.

The Classifieds gear opens Manage Classifieds, the plus opens inline
creation, and a feed opens inline Listings. The Stories gear opens Manage
Stories. Settings tabs navigate on activation and preserve history when
reselected.

Both application typechecks and builds passed. Lint reported 42 warnings
and zero errors. All 554 frontend tests passed. With local UTF-8 PostgreSQL,
2,701 API tests passed and two skipped. The API startup import passed.
The Chromium fixture passed 146 assertions at 1280 and 390 pixels.

The draft PR records the hosted checks for this branch. Review the service
in #134 before the workspace changes in #136.
