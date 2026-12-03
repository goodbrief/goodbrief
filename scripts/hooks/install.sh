#!/usr/bin/env sh
set -eu
cd "$(git rev-parse --show-toplevel)"
test -x scripts/hooks/pre-push
git config --local core.hooksPath scripts/hooks
