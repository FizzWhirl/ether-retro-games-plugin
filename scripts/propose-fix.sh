#!/usr/bin/env bash
# Turn what Claude Code found (catalogue-review.yml, ADR-0117; upstream-drift.yml, ADR-0123) into a pull
# request, when it left a fix, or a comment on the issue about it, or an issue of
# its own.
#
#   scripts/propose-fix.sh catalogue|r-roms|minerva <dir with report.md and fix.patch> <run url>
#
# The patch is applied and committed, never run: it was made by a job that read other projects' text.
set -euo pipefail

case "$1" in
  catalogue)
    branch=catalogue/fix about="Catalogue: platforms held at their last build" own="Catalogue: a change to look at"
    after="Merging it builds the catalogue again; a platform that then passes the guard is no longer held." ;;
  r-roms | minerva)
    name=Minerva; [ "$1" = minerva ] || name=r-Roms
    branch="drift/$1-fix" about="Upstream drift: $name changed" own="Upstream drift: a change to look at"
    after="The issue closes at the first daily check that finds nothing different." ;;
  *) echo "usage: $0 catalogue|r-roms|minerva <dir> <run url>" >&2; exit 2 ;;
esac
report="$2/report.md" patch="$2/fix.patch" run="$3"
verdict="$(head -1 "$report" | tr -d '`' | cut -c1-120)"
title="${verdict#*: }"
body="$(mktemp)"
{ tail -n +2 "$report"; echo; echo "Found by [this run]($run)."; } > "$body"
cat "$report" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"

if [ -s "$patch" ]; then
  if git apply --numstat "$patch" | cut -f3- | grep -qE '(^|[{/ ])\.github/|^scripts/'; then
    verdict="look: a fix that touches the workflows, not proposed"
  else
    branch="$branch-$(date -u +%Y%m%d-%H%M)"
    git switch -q -c "$branch"
    git apply --index --binary "$patch"
    git config user.name "github-actions[bot]"
    git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
    git commit -q -m "$title" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
    git push -q origin "$branch"
    printf '\n%s\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n' "$after" >> "$body"
    gh pr create --base main --head "$branch" --title "$title" --body-file "$body"
    # A pull request opened with a workflow's token starts no checks of its own.
    gh workflow run ci.yml --ref "$branch"
    exit 0
  fi
fi

number="$(gh issue list --state open --search "in:title \"$about\"" --json number,title --jq "map(select(.title == \"$about\"))[0].number // empty")"
if [ -n "$number" ]; then
  gh issue comment "$number" --body-file "$body"
  # Held counts the review found right are taken, within limits (ADR-0127).
  if [ "$1" = catalogue ]; then node "$(dirname "$0")/../hosted/scripts/auto-merge.ts" accept "$report"; fi
elif [[ "$verdict" != fine:* && "$verdict" != accept:* ]]; then
  "$(dirname "$0")/issue-state.sh" open "$own" "$body"
fi
