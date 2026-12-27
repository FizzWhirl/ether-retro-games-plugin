#!/usr/bin/env bash
# Build the catalogue on the Owner's Mac, as catalogue.yml does on GitHub, and optionally publish it
# (owner, 2026-12-14: Actions minutes; reverts with the rest once v1 is public, docs/status.md).
#
#   scripts/build-catalogue-local.sh [--publish] [--no-igdb] [--scan-minutes N] [--page-minutes N]
#                                    [--ignore-drift] [--accept-drop <slug>[:<field>]]... [slug...]
#
# Builds the commit checked out here, from a clean worktree of it, into the test instance's local copy
# (~/.ether-test/catalogue/releases/download/<tag>/, which install-test.sh packages the plugin to read),
# so the test instance adopts it at its next maintenance slice. The release's current files are the
# PREVIOUS build: a platform whose source fails today keeps them, and named platforms rebuild alone.
# The Software Library scans are kept in ~/.ether-test/catalogue/library-scan, started from the
# `software-library` release, and read further for --scan-minutes (default 35, as CI; 0 reads nothing
# more).
# Minerva's file-page SHA-1s (`hosted/src/sources/minerva-digests.ts`) are kept the same way, in
# ~/.ether-test/catalogue/minerva-pages, started from the `minerva-pages` release: only a row that is new
# or changed is read, one page every 1.5 s, for --page-minutes (default 35; 0 reads nothing more). A
# build naming platforms reads only theirs.
#
# The upstream drift check (`scripts/upstream-drift.sh`) runs first, on the commit being built. Drift in
# Minerva's pages or the r-Roms megathread, which the catalogue and its sources are read from, stops a
# --publish before anything is built (--ignore-drift publishes anyway); a newer RomM, Argosy or Grout
# release is only reported, as it changes nothing the catalogue holds. Without --publish drift is
# reported and the build goes on.
#
# The regression guard (`hosted/scripts/catalogue-guard.ts`) then compares the build with the release it
# replaces (PREVIOUS; for a new import format, the newest older catalogue release), platform by platform:
# games, games with a copy the catalogue names, each source's count, metadata, and the files and regions of
# the last build that carried over, and what a naming fault adds. A platform with a count that falls or
# rises past its threshold is held at its
# last build and the rest are published (ADR-0116); only one that cannot be held stops a --publish.
# `--accept-drop <slug>` accepts a platform's drops, `--accept-drop <slug>:<field>` one field's, by the
# pinned slug (`dc`, not `dreamcast`); one that names no platform or field the guard reports stops it. The
# table goes to the build log and, with what was accepted, to the release notes.
#
# After it, `hosted/scripts/catalogue-former-ids.ts` compares the ids of the two builds and publishes, for
# each id gone, the game that now holds its file, so a viewer's saves follow it (ADR-0112).
#
# --publish then replaces the GitHub release's files as catalogue.yml does: every platform's files,
# then catalogue.json, then the assets the build no longer holds; and uploads the scans. Without it,
# nothing leaves this machine.
#
# IGDB's fields need the project's Twitch app: IGDB_CLIENT_ID and IGDB_CLIENT_SECRET in the
# environment, or in ~/.ether-test/keys/igdb.env (mode 600, `export IGDB_CLIENT_ID=…` lines), which
# this sources without printing. Without them the build stops, because a catalogue built without IGDB
# drops every IGDB field the release has; --no-igdb builds anyway (never with --publish).
#
# Achievement counts need a RetroAchievements web API key: RA_API_KEY in the environment, or in
# ~/.ether-test/keys/retroachievements.env (mode 600, `export RA_API_KEY=…`). Without it the build
# leaves the counts out, and --publish refuses, because the release would lose them. The same key reads
# RetroAchievements' hacks and translations (ADR-0101, `hosted/scripts/rapatches-scan.ts`), kept in
# ~/.ether-test/catalogue/rapatches-scan and read further each build for --ra-minutes (default 35).
#
# Romhacking.net's hacks and translations (ADR-0105) are read from the `romhacking-scan` release, or from
# ~/.ether-test/catalogue/romhacking-scan when this Mac has a scan of its own. The scan is not run here:
# it applies every patch to its base, and is run on its own (`hosted/scripts/romhacking-scan.ts`).
#
# En-ROMs' fan translations (ADR-0091) need the owner's archive.org keys: IA_ACCESS and IA_SECRET in the
# environment, or in ~/.ether-test/keys/archiveorg.env (mode 600), sourced without printing. Without
# them the build leaves En-ROMs out, and --publish refuses.
set -euo pipefail

publish=false igdb=true minutes=35 page_minutes=35 ra_minutes=35 platforms=() ignore_drift=false accepted=()
while [ $# -gt 0 ]; do
  case "$1" in
    --publish) publish=true ;;
    --no-igdb) igdb=false ;;
    --scan-minutes) minutes="${2:?minutes}"; shift ;;
    --page-minutes) page_minutes="${2:?minutes}"; shift ;;
    --ra-minutes) ra_minutes="${2:?minutes}"; shift ;;
    --ignore-drift) ignore_drift=true ;;
    --accept-drop) accepted+=(--accept-drop "${2:?--accept-drop needs <slug>[:<field>]}"); shift ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) platforms+=("$1") ;;
  esac
  shift
done
if $publish && ! $igdb; then echo "--publish needs IGDB: a release without it loses IGDB's fields" >&2; exit 2; fi

if [ -z "${IGDB_CLIENT_ID:-}" ] && [ -f "$HOME/.ether-test/keys/igdb.env" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.ether-test/keys/igdb.env"
fi
if $igdb && { [ -z "${IGDB_CLIENT_ID:-}" ] || [ -z "${IGDB_CLIENT_SECRET:-}" ]; }; then
  echo "no IGDB keys: set IGDB_CLIENT_ID and IGDB_CLIENT_SECRET, or put them in ~/.ether-test/keys/igdb.env; --no-igdb builds without" >&2
  exit 2
fi
$igdb || unset IGDB_CLIENT_ID IGDB_CLIENT_SECRET
if [ -z "${RA_API_KEY:-}" ] && [ -f "$HOME/.ether-test/keys/retroachievements.env" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.ether-test/keys/retroachievements.env"
fi
if [ -z "${RA_API_KEY:-}" ]; then
  if $publish; then echo "--publish needs RA_API_KEY (or ~/.ether-test/keys/retroachievements.env): a release without it loses the achievement counts" >&2; exit 2; fi
  echo "no RetroAchievements key: building without achievement counts" >&2
fi
if { [ -z "${IA_ACCESS:-}" ] || [ -z "${IA_SECRET:-}" ]; } && [ -f "$HOME/.ether-test/keys/archiveorg.env" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.ether-test/keys/archiveorg.env"
fi
if [ -z "${IA_ACCESS:-}" ] || [ -z "${IA_SECRET:-}" ]; then
  if $publish; then echo "--publish needs IA_ACCESS and IA_SECRET (or ~/.ether-test/keys/archiveorg.env): a release without them loses En-ROMs' fan translations" >&2; exit 2; fi
  echo "no archive.org keys: building without En-ROMs' fan translations" >&2
fi

repo="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
sha="$(git rev-parse HEAD)"
if $publish; then
  [ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "uncommitted changes: --publish builds the commit, so commit first" >&2; exit 1; }
  git fetch -q origin main
  git merge-base --is-ancestor "$sha" origin/main || { echo "${sha:0:7} is not on main: publish only what main holds" >&2; exit 1; }
fi

# Upstream drift first, on this commit's code: a page the build reads that changed shape stops a publish
# before hours of building. The RomM shape diff needs Docker and says nothing of the catalogue.
drift_check="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/upstream-drift.sh"
if ! "$drift_check" --ref "$sha" --only minerva,rroms --no-parity; then
  if $publish && ! $ignore_drift; then
    echo "upstream drift in Minerva or r-Roms (above): the catalogue reads those pages, so nothing is built or published (--ignore-drift publishes anyway)" >&2
    exit 1
  fi
  echo "upstream drift in Minerva or r-Roms (above)$($publish && echo ', ignored by --ignore-drift'); building anyway" >&2
fi
"$drift_check" --ref "$sha" --only releases --no-parity ||
  echo "a newer RomM, Argosy or Grout release (above): adopt it in its own change; it changes nothing the catalogue holds" >&2

work="$(mktemp -d)"
git worktree add -q --detach "$work/tree" "$sha"
trap 'git worktree remove --force "$work/tree" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
cd "$work/tree/hosted"
npm ci --silent
export GH_TOKEN="${GH_TOKEN:-$(gh auth token)}" GITHUB_TOKEN="${GITHUB_TOKEN:-$(gh auth token)}"
tag="$(node scripts/build-catalogue.ts --tag)"
dest="$HOME/.ether-test/catalogue/releases/download/$tag"
scans="$HOME/.ether-test/catalogue/library-scan"
mkdir -p "$scans" "$work/previous" "$work/out"

echo "building ${sha:0:7} as $tag$($igdb || echo ', without IGDB')"
# The release's scans fill in only what this Mac has not read itself: a local scan is the release's plus
# what earlier local builds read on, and replacing it would throw that reading away unpublished.
mkdir -p "$work/scans"
gh release download software-library -R "$repo" --dir "$work/scans" --pattern '*.scan.json.gz' 2>/dev/null || true
for scan in "$work/scans"/*.scan.json.gz; do
  [ -e "$scan" ] && [ ! -e "$scans/$(basename "$scan")" ] && cp "$scan" "$scans/"
done
if [ ${#platforms[@]} -eq 0 ] && [ "$minutes" != 0 ]; then node scripts/software-library-scan.ts "$scans" "$minutes"; fi
# Minerva's page SHA-1s, likewise: the release's scan only where this Mac has none of its own.
pages="$HOME/.ether-test/catalogue/minerva-pages"
mkdir -p "$pages"
[ -e "$pages/minerva-pages.json.gz" ] || gh release download minerva-pages -R "$repo" --dir "$pages" --pattern 'minerva-pages.json.gz' 2>/dev/null || true
if [ "$page_minutes" != 0 ]; then node scripts/minerva-page-scan.ts "$pages" "$page_minutes" ${platforms[@]+"${platforms[@]}"}; fi
# RetroAchievements' patches, likewise: the release's scan only where this Mac has none of its own.
ra_scan="$HOME/.ether-test/catalogue/rapatches-scan"
mkdir -p "$ra_scan"
[ -e "$ra_scan/rapatches.scan.json.gz" ] || gh release download rapatches-scan -R "$repo" --dir "$ra_scan" --pattern 'rapatches.scan.json.gz' 2>/dev/null || true
if [ ${#platforms[@]} -eq 0 ] && [ "$ra_minutes" != 0 ]; then node scripts/rapatches-scan.ts "$ra_scan" "$ra_minutes"; fi
# Romhacking.net's scan, read as it is.
rhdn_scan="$HOME/.ether-test/catalogue/romhacking-scan"
mkdir -p "$rhdn_scan"
[ -e "$rhdn_scan/romhacking.scan.json.gz" ] || gh release download romhacking-scan -R "$repo" --dir "$rhdn_scan" --pattern 'romhacking.scan.json.gz' 2>/dev/null || true
release="$work/tree/scripts/catalogue-release.sh"
GH_REPO="$repo" "$release" fetch "$tag" "$work/previous" 2>/dev/null || true

started=$(date +%s)
LIBRARY_SCANS="$scans" MINERVA_PAGES="$pages" RA_PATCHES="$ra_scan" ROMHACKING="$rhdn_scan" PREVIOUS="$work/previous" node --max-old-space-size=6144 scripts/build-catalogue.ts "$work/out" ${platforms[@]+"${platforms[@]}"}
echo "built in $(( $(date +%s) - started )) s"

# The regression guard, against the release this build replaces; a new import format has none, so the
# newest older catalogue release stands in.
baseline="$work/previous"
if [ ! -e "$baseline/catalogue.json" ]; then
  older="$(gh release list -R "$repo" --limit 200 --json tagName -q '.[].tagName' | sed -n 's/^catalogue-\([0-9][0-9]*\)$/\1/p' |
    awk -v now="${tag#catalogue-}" '$1 < now' | sort -n | tail -1)"
  if [ -n "$older" ]; then
    baseline="$work/baseline" && mkdir -p "$baseline"
    GH_REPO="$repo" "$release" fetch "catalogue-$older" "$baseline"
  fi
fi
# What moved, for a person or Claude Code to look at (ADR-0117), before the guard puts anything back.
review="$HOME/.ether-test/catalogue/review"
rm -rf "$review"
node --max-old-space-size=6144 scripts/catalogue-review.ts "$baseline" "$work/out" "$review"
if [ -e "$review/review.md" ]; then echo "look at $review/review.md"; fi
guard=true
node --max-old-space-size=6144 scripts/catalogue-guard.ts "$baseline" "$work/out" --hold --notes "$work/guard.md" ${accepted[@]+"${accepted[@]}"} || guard=false
if ! $guard; then
  if $publish; then echo "the regression guard refuses this build: nothing is copied or published" >&2; exit 1; fi
  echo "the regression guard would refuse this build's --publish" >&2
fi
# The ids games had in that release, each with the game now holding its file (ADR-0112): after the guard,
# which may have put a platform back.
node --max-old-space-size=6144 scripts/catalogue-former-ids.ts "$baseline" "$work/out"

# Into the local copy whole, so the test instance never reads half of one build.
rm -rf "$dest.new" && "$release" pack "$work/out" "$dest.new"
rm -rf "$dest.old"; [ ! -d "$dest" ] || mv "$dest" "$dest.old"
mv "$dest.new" "$dest" && rm -rf "$dest.old"
echo "the test instance's copy is $dest"

if $publish; then
  cd "$work/out"
  {
    echo "The built catalogue for import format ${tag#catalogue-} (ADR-0076). Replaced by each build; read by the plugin, not installed."
    echo
    echo "## This build: ${sha:0:7}, against the last one (scripts/build-catalogue-local.sh's regression guard)"
    echo
    head -c 100000 "$work/guard.md"
  } > "$work/notes.md"
  GH_REPO="$repo" "$release" publish "$work/out" "$tag" "$work/notes.md"
  if ls "$scans"/*.scan.json.gz >/dev/null 2>&1; then
    gh release view software-library -R "$repo" >/dev/null 2>&1 ||
      gh release create software-library -R "$repo" --title "Software Library scan" --latest=false \
        --notes "What the catalogue build has read of the Internet Archive's Software Library (ADR-0077). Read by the build, not the plugin."
    gh release upload software-library -R "$repo" --clobber "$scans"/*.scan.json.gz
  fi
  if [ -e "$pages/minerva-pages.json.gz" ]; then
    gh release view minerva-pages -R "$repo" >/dev/null 2>&1 ||
      gh release create minerva-pages -R "$repo" --title "Minerva page scan" --latest=false \
        --notes "The SHA-1s the catalogue build has read from Minerva's file pages (minerva-digests.ts). Read by the build, not the plugin."
    gh release upload minerva-pages -R "$repo" --clobber "$pages/minerva-pages.json.gz"
  fi
  if [ -e "$ra_scan/rapatches.scan.json.gz" ]; then
    gh release view rapatches-scan -R "$repo" >/dev/null 2>&1 ||
      gh release create rapatches-scan -R "$repo" --title "RAPatches scan" --latest=false \
        --notes "What the catalogue build has read of RetroAchievements' patches (ADR-0101). Read by the build, not the plugin."
    gh release upload rapatches-scan -R "$repo" --clobber "$ra_scan/rapatches.scan.json.gz"
  fi
  echo "published ${sha:0:7} to $tag"
fi
