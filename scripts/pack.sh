#!/usr/bin/env bash
# Build the installable package: the files Ether reads, at the paths the manifest names, and nothing
# else. CI, the release workflow and hosted/scripts/install-test.sh all package through this, so what
# is tested is what ships.
#
#   scripts/pack.sh [--edition marketplace|sources] [out.etherpkg]
# An edition other than the full plugin has its own default filename, and is built by
# `node scripts/editions.mjs` in hosted/.
#
# It does not build: run `npm run build` (or the gate) in hosted/ first. Prints the package's path.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

version="$(node -p 'require("./manifest.json").version')"
edition=full
if [[ ${1:-} == --edition ]]; then
  [[ ${2:-} == marketplace || ${2:-} == sources ]] || { echo "pack: unknown edition" >&2; exit 1; }
  edition=$2
  shift 2
fi
suffix=""
[[ $edition == full ]] || suffix="-$edition"
out="${1:-.tmp/retro-games-$version$suffix.etherpkg}"

# The manifest's entry and icon must be in the package, or the install is refused.
entry="$(node -p 'require("./manifest.json").ether.runtime.entry')"
icon="$(node -p 'require("./manifest.json").ether.icon')"
# So must each integration's logo: Ether refuses a logo the package lacks.
logos=()
while IFS= read -r logo; do [ -n "$logo" ] && logos+=("$logo"); done < <(node -p '(require("./manifest.json").ether.contributes.integrations ?? []).map((i) => i.logo ?? "").join("\n")')
[[ $edition == sources ]] && logos=()
files=(manifest.json settings.schema.json "$icon" "$entry" ${logos[@]+"${logos[@]}"})
for f in "${files[@]}"; do
  [[ $edition != full && $f == "$entry" ]] && continue
  [ -f "$f" ] || { echo "pack: $f is missing (the manifest names it)" >&2; exit 1; }
done

mkdir -p "$(dirname "$out")"
rm -f "$out"
# -X drops extra file attributes; a fixed mtime makes the archive the same bytes for the same inputs.
stage="$(mktemp -d "${TMPDIR:-/tmp}/ether-romm-pack.XXXXXX")"
trap 'rm -rf "$stage"' EXIT
for f in "${files[@]}"; do
  mkdir -p "$stage/$(dirname "$f")"
  if [[ $edition != full && $f == "$entry" ]]; then
    cp ".tmp/$edition/plugin.js" "$stage/$f"
  else
    cp "$f" "$stage/$f"
  fi
  touch -t 202601010000 "$stage/$f"
done
if [[ $edition != full ]]; then
  node scripts/edition-metadata.mjs "$edition" "$stage"
  cp icon-marketplace.svg "$stage/icon-marketplace.svg"
  touch -t 202601010000 "$stage/manifest.json" "$stage/settings.schema.json" "$stage/icon-marketplace.svg"
  for i in "${!files[@]}"; do
    if [[ ${files[$i]} == "$icon" ]]; then files[$i]=icon-marketplace.svg; fi
  done
fi
(cd "$stage" && zip -X -q -D "$root/$out" "${files[@]}")
echo "$out"
