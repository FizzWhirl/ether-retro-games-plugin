#!/usr/bin/env bash
# Run Grout's own RomM client and download planning against a server (compat/README.md).
#
#   compat/run-grout.sh <grout checkout> <server base URL>
#
# Copies compat/grout/*_test.go into Grout's packages, runs them, and removes them again.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
grout="$(cd "${1:?grout checkout}" && pwd)"
url="${2:?server base URL}"
cp "$here/grout/romm_compat_test.go" "$grout/romm/zz_compat_test.go"
cp "$here/grout/download_compat_test.go" "$grout/download/zz_compat_test.go"
trap 'rm -f "$grout/romm/zz_compat_test.go" "$grout/download/zz_compat_test.go"' EXIT
cd "$grout"
COMPAT_URL="$url" CGO_ENABLED=0 go test -tags compat -count=1 -run 'TestCompat' -v ./romm ./download
