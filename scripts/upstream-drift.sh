#!/usr/bin/env bash
# Upstream drift, checked on the Owner's Mac once a day (CONTRIBUTING.md, "Upstream drift"): the live
# Minerva pages, the r-Roms megathread and the newest RomM, Argosy and Grout releases against what
# origin/main's code assumes (hosted/scripts/upstream-drift.ts). On drift it opens one GitHub issue,
# labelled `upstream-drift`, or comments on the open one when the report changed; once nothing differs
# it closes it. When RomM has a newer release and Docker is running, compat/parity.ts is also run
# against that release.
#
#   scripts/upstream-drift.sh                  check, and open, update or close the issue
#   scripts/upstream-drift.sh --dry-run        check, and print the issue instead of filing it
#   scripts/upstream-drift.sh --no-parity      skip the RomM shape diff at a newer RomM
#   scripts/upstream-drift.sh --ref <commit>   check that commit's code instead of origin/main's
#   scripts/upstream-drift.sh --only <list>    check only these of minerva,rroms,releases; files no issue
#   scripts/upstream-drift.sh --install-daily  run it every day at 06:30 (a LaunchAgent; see the doc)
#
# Exits 1 on drift. It needs node (22.18 or later), gh signed in, and for the parity run Docker and
# python3. Its GitHub token is gh's own, passed in the environment and never written anywhere.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
common="$(cd "$(git -C "$here" rev-parse --git-common-dir)" && pwd)"
dry=false parity=true ref=origin/main only=""
while [ $# -gt 0 ]; do
  arg="$1"
  shift
  case "$arg" in
    --dry-run) dry=true ;;
    --no-parity) parity=false ;;
    --ref) ref="${1:?--ref needs a commit}"; shift ;;
    # A part of the check: its clean run says nothing of the rest, so it neither files nor closes the issue.
    --only) only="${1:?--only needs minerva, rroms or releases}"; shift ;;
    --install-daily)
      label=org.ether-retro-games-plugin.upstream-drift
      plist="$HOME/Library/LaunchAgents/$label.plist"
      mkdir -p "$(dirname "$plist")"
      cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>$here/scripts/upstream-drift.sh</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$PATH</string></dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>6</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>$common/upstream-drift.log</string>
  <key>StandardErrorPath</key><string>$common/upstream-drift.log</string>
</dict>
</plist>
EOF
      launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
      launchctl bootstrap "gui/$(id -u)" "$plist"
      echo "installed $plist: daily at 06:30, log in $common/upstream-drift.log"
      exit 0
      ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

echo "== upstream drift, $(date -u +%Y-%m-%dT%H:%M:%SZ)"
git -C "$here" fetch -q origin main
sha="$(git -C "$here" rev-parse "$ref^{commit}")"
work="$(mktemp -d)"
server="" romm_up=false
PROJECT=upstream-drift-romm PLUGIN_PORT=8791
export ROMM_PORT=8081
cleanup() {
  [ -z "$server" ] || kill "$server" 2>/dev/null || true
  [ "$romm_up" = false ] || ROMM_VERSION="$romm" docker compose -p "$PROJECT" -f "$work/tree/compat/romm/compose.yml" down -v >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
# origin/main's files, not a worktree: nothing to register or remove.
mkdir -p "$work/tree"
git -C "$here" archive "$sha" | tar -x -C "$work/tree"
cd "$work/tree"

GH_TOKEN="${GH_TOKEN:-$(gh auth token)}"
export GH_TOKEN
status=0
node hosted/scripts/upstream-drift.ts ${only:+--only "$only"} > "$work/report.md" || status=$?

# A newer RomM: the plugin's reply shapes against it, as compat.yml's daily run does on GitHub.
romm="$(sed -n 's/^## RomM \([^ ]*\) (published.*/\1/p' "$work/report.md")"
if [ -n "$romm" ] && [ "$parity" = true ]; then
  if docker info >/dev/null 2>&1; then
    {
      echo
      echo "## The plugin's reply shapes against RomM $romm (compat/parity.ts)"
      echo
    } >> "$work/report.md"
    venv="$common/local-ci-cache/venv"
    [ -x "$venv/bin/python3" ] || { python3 -m venv "$venv" && "$venv/bin/pip" install --quiet requests; }
    # Its own compose project and ports, so a local-ci.sh parity run beside it is left alone.
    if compat/serve.sh "$PLUGIN_PORT" >/dev/null && server="$(pgrep -f "scripts/serve-fixture.ts $PLUGIN_PORT" | head -1)" &&
      romm_up=true && ROMM_VERSION="$romm" docker compose -p "$PROJECT" -f compat/romm/compose.yml up -d --wait >/dev/null 2>&1 &&
      token="$(ROMM_URL="http://127.0.0.1:$ROMM_PORT" "$venv/bin/python3" compat/romm/provision.py)"; then
      if node compat/parity.ts --romm "http://127.0.0.1:$ROMM_PORT" --romm-token "$token" --plugin "http://127.0.0.1:$PLUGIN_PORT/romm" > "$work/parity.txt" 2>&1; then
        echo "No new difference." >> "$work/report.md"
      else
        echo "**New differences**, or ones that are gone:" >> "$work/report.md"
      fi
      { echo; echo '```'; tail -80 "$work/parity.txt"; echo '```'; } >> "$work/report.md"
    else
      echo "Not run: RomM $romm or the plugin did not start here." >> "$work/report.md"
    fi
  else
    printf '\nThe RomM shape diff at %s was not run: Docker is not running here.\n' "$romm" >> "$work/report.md"
  fi
fi

cat "$work/report.md"
[ -z "$only" ] || exit "$status"
title="$(head -1 "$work/report.md" | sed 's/^# //')"
mark="<!-- upstream-drift $(grep -v '^r-Roms yields' "$work/report.md" | shasum -a 256 | cut -c1-16) -->"
repo="$(cd "$here" && gh repo view --json nameWithOwner -q .nameWithOwner)"
open="$(gh issue list -R "$repo" --label upstream-drift --state open --json number -q '.[0].number // empty' 2>/dev/null || true)"

if [ "$status" -ne 0 ]; then
  { echo; echo "Checked origin/main at ${sha:0:7}."; echo; echo "$mark"; } >> "$work/report.md"
  if [ "$dry" = true ]; then
    echo "== would ${open:+comment on #$open}${open:-open an issue}: $title"
  elif [ -z "$open" ]; then
    gh label create upstream-drift -R "$repo" --color d93f0b --description "Minerva, r-Roms, RomM or a client changed under the plugin" --force >/dev/null
    gh issue create -R "$repo" --title "$title" --label upstream-drift --body-file "$work/report.md"
  elif gh issue view "$open" -R "$repo" --json body,comments -q '.body, .comments[].body' | grep -qF "$mark"; then
    echo "== #$open already reports this"
  else
    gh issue comment "$open" -R "$repo" --body-file "$work/report.md"
    gh issue edit "$open" -R "$repo" --title "$title" >/dev/null
  fi
elif [ -n "$open" ]; then
  if [ "$dry" = true ]; then
    echo "== would close #$open"
  else
    gh issue close "$open" -R "$repo" --comment "No upstream drift at ${sha:0:7}, $(date -u +%Y-%m-%d)."
  fi
fi
exit "$status"
