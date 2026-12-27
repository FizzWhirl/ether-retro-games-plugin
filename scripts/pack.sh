#!/usr/bin/env bash
# Build the installable package: the files Ether reads, at the paths the manifest names, and nothing
# else. CI, the release workflow and hosted/scripts/install-test.sh all package through this, so what
# is tested is what ships.
#
#   scripts/pack.sh [out.etherpkg]     default: .tmp/retro-games-<version>.etherpkg
#
# It does not build: run `npm run build` (or the gate) in hosted/ first. Prints the package's path.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

version="$(node -p 'require("./manifest.json").version')"
out="${1:-.tmp/retro-games-$version.etherpkg}"

# The manifest's entry and icon must be in the package, or the install is refused.
entry="$(node -p 'require("./manifest.json").ether.runtime.entry')"
icon="$(node -p 'require("./manifest.json").ether.icon')"
# So must each integration's logo: Ether refuses a logo the package lacks.
logos=()
while IFS= read -r logo; do [ -n "$logo" ] && logos+=("$logo"); done < <(node -p '(require("./manifest.json").ether.contributes.integrations ?? []).map((i) => i.logo ?? "").join("\n")')
files=(manifest.json settings.schema.json "$icon" "$entry" "${logos[@]}")
for f in "${files[@]}"; do
  [ -f "$f" ] || { echo "pack: $f is missing (the manifest names it)" >&2; exit 1; }
done

mkdir -p "$(dirname "$out")"
rm -f "$out"
# -X drops extra file attributes; a fixed mtime makes the archive the same bytes for the same inputs.
stage="$(mktemp -d "${TMPDIR:-/tmp}/ether-romm-pack.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
for f in "${files[@]}"; do
  mkdir -p "$stage/$(dirname "$f")"
  cp "$f" "$stage/$f"
  touch -t 202601010000 "$stage/$f"
done
(cd "$stage" && zip -X -q -D "$root/$out" "${files[@]}")
echo "$out"
