#!/usr/bin/env bash
# Keep one issue in step with a state a workflow finds, matched by its exact title.
#
#   scripts/issue-state.sh open <title> <body-file>     open it, or replace the open one's body
#   scripts/issue-state.sh close <title> <comment>      close it if it is open
set -euo pipefail

title="$2"
number="$(gh issue list --state open --search "in:title \"$title\"" --json number,title --jq "map(select(.title == \"$title\"))[0].number // empty")"
case "$1" in
  open) if [ -n "$number" ]; then gh issue edit "$number" --body-file "$3"; else gh issue create --title "$title" --label needs-triage --body-file "$3"; fi ;;
  close) [ -z "$number" ] || gh issue close "$number" --comment "$3" ;;
  *) echo "usage: $0 open <title> <body-file> | close <title> <comment>" >&2; exit 2 ;;
esac
