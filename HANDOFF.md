# Handoff

Development of GoodBrief happens only in this repository. The previous private
repository is now a small private layer that deploys a pinned commit of this one;
the old export and sync step no longer exists.

`main` is at `341b7e98`. Branch `content/remove-hosted-signin-link` removes the
hosted-app sign-in link from the footer of `public/open-source/index.html`. The
rest of the page is unchanged. There is no application, CI or schema change.

Verified by inspecting the one-line footer edit. Lint, typecheck, tests and
build were not rerun for this static HTML change; PR CI covers them.

Open: merge only after review and green CI. Publishing the page is a separate
operator step and is not part of this PR. Self-hosting with Docker Compose is
still planned, not built.

Start from an issue, branch from `main`, and run `bash scripts/hooks/install.sh`
first in a new clone.
