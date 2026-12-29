#!/usr/bin/env bash
# actionlint over .github/workflows (Linux amd64: CI's machine).
#
# actionlint 1.7.12 does not know `parallel:` yet and refuses it (rhysd/actionlint#693), so it reads copies
# with each group's steps in a row: every step is still checked, and the line numbers stay the same.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$root/.tmp/actionlint"
rm -rf "$work" && mkdir -p "$work"
cd "$work"
curl -fsSLo a.tar.gz https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz
echo "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8  a.tar.gz" | sha256sum -c -
tar xzf a.tar.gz actionlint
git init -q . && cp -R "$root/.github" .github
for file in .github/workflows/*.yml; do
  awk '
    { match($0, /^ */); indent = RLENGTH }
    group && NF && indent <= at { group = 0 }
    /^ *- parallel:$/ { group = 1; at = indent; print ""; next }
    { print group ? substr($0, 5) : $0 }' "$root/$file" >"$file"
done
SHELLCHECK_OPTS=--severity=warning ./actionlint
