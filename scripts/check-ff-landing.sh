#!/usr/bin/env bash
# Read-only preflight. Supply the fetched main SHA and exact green PR head SHA.
set -eu
export GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE=/dev/null
fail() {
  echo "Fast-forward preflight requires current origin/main and its single-parent child." >&2
  exit 1
}
[[ $# == 2 && $1 =~ ^[0-9a-f]{40}$ && $2 =~ ^[0-9a-f]{40}$ ]] || fail
cd "$(git rev-parse --show-toplevel)"
[[ $(git rev-parse --verify refs/remotes/origin/main) == "$1" ]] || fail
[[ $(git rev-list --parents -n 1 "$2" -- 2>/dev/null) == "$2 $1" ]] || fail
exec python3 -B scripts/scan/scan.py range "$1..$2" --ref refs/heads/main
