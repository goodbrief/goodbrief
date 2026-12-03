#!/usr/bin/env bash
# Run from the repository root on Linux x86_64.
set -euo pipefail

version=8.30.1
archive="gitleaks_${version}_linux_x64.tar.gz"
sha256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
tools_dir=$(mktemp -d)
trap 'rm -rf -- "$tools_dir"' EXIT

curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --output "$tools_dir/$archive" \
  "https://github.com/gitleaks/gitleaks/releases/download/v$version/$archive"
printf '%s  %s\n' "$sha256" "$tools_dir/$archive" | sha256sum --check --strict
tar -xzf "$tools_dir/$archive" -C "$tools_dir" gitleaks
"$tools_dir/gitleaks" "$@" --config .gitleaks.toml --redact=100 --ignore-gitleaks-allow
