# Handoff

Development of GoodBrief happens only in this repository. The previous private
repository is now a small private layer that deploys a pinned commit of this one;
the old export and sync step no longer exists.

State at cutover: `main` is the application as of the last export plus the changes
listed in the cutover PRs. CI is the public application workflow plus the
privacy scan. Self-hosting with Docker Compose is still planned, not built.

Open: nothing blocks work. Start from an issue, branch from `main`, open a PR and
run `bash scripts/hooks/install.sh` first in a new clone.
