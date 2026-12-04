#!/usr/bin/env bash
# Run from the repository root.
set -euo pipefail

version=8.30.1
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64) platform=linux_x64; sha256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
  Linux/aarch64) platform=linux_arm64; sha256=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;;
  Darwin/x86_64) platform=darwin_x64; sha256=dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709 ;;
  Darwin/arm64) platform=darwin_arm64; sha256=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
  *) echo "Unsupported Gitleaks platform." >&2; exit 1 ;;
esac
archive="gitleaks_${version}_${platform}.tar.gz"
tools_dir=$(mktemp -d)
trap 'rm -rf -- "$tools_dir"' EXIT

curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --output "$tools_dir/$archive" \
  "https://github.com/gitleaks/gitleaks/releases/download/v$version/$archive"
if command -v sha256sum >/dev/null; then
  checksum=$(sha256sum "$tools_dir/$archive")
else
  checksum=$(shasum -a 256 "$tools_dir/$archive")
fi
if [[ "${checksum%% *}" != "$sha256" ]]; then
  echo "Pinned Gitleaks archive checksum mismatch." >&2
  exit 1
fi
tar -xzf "$tools_dir/$archive" -C "$tools_dir" gitleaks
scan_args=(--config .gitleaks.toml --redact=100 --ignore-gitleaks-allow)
case "${1:-}" in
  git|dir)
    export GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE="$tools_dir/no-grafts"
    # Some upstream Git read errors produce a diagnostic and a successful exit.
    # A clean scan at warning level is silent. Consume diagnostics without logging them.
    if ! "$tools_dir/gitleaks" "$@" "${scan_args[@]}" --no-banner --no-color --log-level=warn \
        2>&1 | cmp -s - /dev/null; then
      echo "Gitleaks found a secret or could not complete the scan." >&2
      exit 1
    fi
    ;;
  *) "$tools_dir/gitleaks" "$@" "${scan_args[@]}" ;;
esac
