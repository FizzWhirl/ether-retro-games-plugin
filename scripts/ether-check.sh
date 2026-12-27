#!/usr/bin/env bash
# Run a released Ether's own offline conformance kit (`ether plugin check`) against a package, the
# check Ether's install runs: copy rules, settings schema, kinds, then each declared route.
#
#   scripts/ether-check.sh <ether tag, e.g. v0.3.32> <package.etherpkg> [report.json]
#
# Linux amd64 (CI) or macOS (scripts/local-ci.sh). Downloads the release with `gh`, verifies it against the release's
# checksums.txt, and keeps only the `ether` binary under .tmp/ether-<tag>/. Exits non-zero when the
# kit reports a conformance error; the JSON report is written to the third argument when given.
set -euo pipefail

tag="${1:?ether tag}"
package="${2:?package}"
report="${3:-}"
repo="braedonsaunders/ether"

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# ETHER_DIR keeps the binary somewhere else between runs (scripts/local-ci.sh).
bin_dir="${ETHER_DIR:-$root/.tmp}/ether-$tag"
ether="$bin_dir/ether"

if [ ! -x "$ether" ]; then
  version="${tag#v}"
  # Linux in CI; the macOS build when scripts/local-ci.sh runs it on the Owner's Mac.
  case "$(uname -s)" in Darwin) build=darwin_universal ;; *) build=linux_amd64 ;; esac
  asset="ether_${version}_${build}.tar.gz"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  gh release download "$tag" -R "$repo" -p "$asset" -p checksums.txt -D "$work"
  (cd "$work" && grep " $asset\$" checksums.txt | shasum -a 256 -c -)
  mkdir -p "$bin_dir"
  tar xzf "$work/$asset" -C "$bin_dir" ether
fi

"$ether" version
if [ -n "$report" ]; then
  set +e
  "$ether" plugin check --json "$package" >"$report"
  status=$?
  set -e
  "$ether" plugin check "$package" || true
  exit "$status"
fi
"$ether" plugin check "$package"
