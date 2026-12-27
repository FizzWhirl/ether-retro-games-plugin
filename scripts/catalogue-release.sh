#!/usr/bin/env bash
# Publish a built catalogue, or put an earlier one back (ADR-0117). Used by catalogue.yml and by
# build-catalogue-local.sh, with `gh` signed in.
#
#   scripts/catalogue-release.sh publish <dir> <tag> <notes-file>
#   scripts/catalogue-release.sh fetch <tag> <dir> [gh release download options]   a release's files, unpacked
#   scripts/catalogue-release.sh pack <dir> <out>     a build's files as a release holds them
#   scripts/catalogue-release.sh list
#   scripts/catalogue-release.sh restore <build>      one of `list`, e.g. catalogue-44-20261224T062406Z
#
# A release holds each file but catalogue.json and the metas as a ZIP of itself, which an install's
# host unpacks (`prebuiltFile`, hosted/src/sources/prebuilt.ts); a build's own folder holds them plain.
#
# `publish` first keeps the build whole, as one archive in the `catalogue-builds` release, where the
# newest $KEEP_BUILDS (7) stay; then replaces the files of <tag>, which installs read. `restore`
# publishes an archive again, with the former ids that lead from today's games to the restored ones
# (ADR-0112). The next build replaces what was restored, so fix or pause that first.
# GH_REPO names another repository, as `gh` reads it.
set -euo pipefail

builds=catalogue-builds
keep="${KEEP_BUILDS:-7}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

kept() { gh release view "$builds" --json assets --jq '.assets[].name' 2>/dev/null | sed -n 's/\.tar$//p' | sort -t- -k3 -r; }

# A build's name: its tag and when it was built.
name_of() { node -e 'const { builtAt } = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(`${process.argv[2]}-${builtAt.replace(/\.\d+/, "").replace(/[-:]/g, "")}`)' "$1/catalogue.json" "$2"; }

pack() {
  local dir="$1" to="$2"
  mkdir -p "$to"
  cp "$dir/catalogue.json" "$dir"/*.meta.json "$to/"
  # shellcheck disable=SC2016
  find "$dir" -maxdepth 1 -type f ! -name catalogue.json ! -name '*.meta.json' -print0 |
    xargs -0 -n 1 -P 4 sh -c 'zip -q -X -9 -j "$1/$(basename "$2").zip" "$2"' _ "$to"
}

unpack() {
  local file
  for file in "$1"/*.zip; do
    [ -e "$file" ] || continue
    unzip -q -o "$file" -d "$1"
    rm "$file"
  done
}

fetch() {
  local tag="$1" to="$2"
  shift 2
  gh release download "$tag" --dir "$to" "$@"
  unpack "$to"
}

publish() {
  local dir="$work/packed" tag="$2" notes="$work/with-licence.md" name
  # The licence and credits go right under the notes' first line: the data is CC BY-SA, not the plugin's MIT.
  { head -n 1 "$3"; echo; sed 's/^# /## /' "$root/CATALOGUE-LICENCE.md"; tail -n +2 "$3"; } > "$notes"
  pack "$1" "$dir"
  name="$(name_of "$dir" "$tag")"
  # Plain tar: its files are compressed. The variable keeps macOS's own `._` files out.
  COPYFILE_DISABLE=1 tar -cf "$work/$name.tar" -C "$dir" .
  gh release view "$builds" >/dev/null 2>&1 ||
    gh release create "$builds" --title "Catalogue builds" --latest=false \
      --notes "The last catalogue builds, whole, to go back to (ADR-0117). Read by scripts/catalogue-release.sh, not the plugin. The data is CC BY-SA 4.0; its sources are credited in CATALOGUE-LICENCE.md."
  gh release upload "$builds" "$work/$name.tar" --clobber
  rm "$work/$name.tar"

  gh release view "$tag" >/dev/null 2>&1 ||
    gh release create "$tag" --title "Catalogue ($tag)" --latest=false --notes-file "$notes"
  # Every platform's files, then the list naming them: an install that reads the list while the
  # platforms are uploading finds a hash that does not match and builds that platform itself.
  find "$dir" -maxdepth 1 -type f ! -name catalogue.json -print0 | xargs -0 gh release upload "$tag" --clobber
  gh release upload "$tag" "$dir/catalogue.json" --clobber
  # Then the files the build no longer holds.
  local files asset
  files="$(ls "$dir")"
  for asset in $(gh release view "$tag" --json assets --jq '.assets[].name'); do
    grep -qxF "$asset" <<<"$files" || gh release delete-asset "$tag" "$asset" --yes
  done
  gh release edit "$tag" --notes-file "$notes" >/dev/null
  echo "published $name to $tag"

  for asset in $(kept | tail -n "+$((keep + 1))"); do gh release delete-asset "$builds" "$asset.tar" --yes; done
}

restore() {
  local name="$1" tag
  tag="${name%-*}"
  kept | grep -qxF "$name" || { echo "no build $name; there are:" >&2; kept >&2; exit 2; }
  mkdir -p "$work/now" "$work/then"
  gh release download "$builds" --pattern "$name.tar" --dir "$work"
  tar -xf "$work/$name.tar" -C "$work/then"
  rm "$work/$name.tar"
  unpack "$work/then"
  fetch "$tag" "$work/now"
  (cd "$root/hosted" && node --max-old-space-size=6144 scripts/catalogue-former-ids.ts "$work/now" "$work/then")
  printf 'The build %s, put back (ADR-0117). Read by the plugin, not installed.\n' "$name" > "$work/notes.md"
  publish "$work/then" "$tag" "$work/notes.md"
}

case "${1:-}" in
  publish) [ $# -eq 4 ] || { echo "usage: $0 publish <dir> <tag> <notes-file>" >&2; exit 2; }; publish "$2" "$3" "$4" ;;
  restore) [ $# -eq 2 ] || { echo "usage: $0 restore <build>" >&2; exit 2; }; restore "$2" ;;
  fetch) [ $# -ge 3 ] || { echo "usage: $0 fetch <tag> <dir> [gh release download options]" >&2; exit 2; }; fetch "${@:2}" ;;
  pack) [ $# -eq 3 ] || { echo "usage: $0 pack <dir> <out>" >&2; exit 2; }; pack "$2" "$3" ;;
  list) kept ;;
  *) echo "usage: $0 publish <dir> <tag> <notes-file> | fetch <tag> <dir> | pack <dir> <out> | restore <build> | list" >&2; exit 2 ;;
esac
