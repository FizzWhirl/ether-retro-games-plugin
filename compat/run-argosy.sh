#!/usr/bin/env bash
# Run Argosy's own Retrofit interface and Moshi models against a server (compat/README.md).
#
#   compat/run-argosy.sh <argosy checkout> <server base URL>
#
# Needs a JDK 17+ and Gradle (CI: actions/setup-java and gradle/actions/setup-gradle).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
argosy="$(cd "${1:?argosy checkout}" && pwd)"
url="${2:?server base URL}"
cd "$here/argosy"
gradle --no-daemon --console=plain test -Pargosy="$argosy" -Purl="$url"
