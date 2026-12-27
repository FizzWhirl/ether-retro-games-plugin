#!/usr/bin/env bash
# Turn what Claude Code found in a catalogue build (catalogue-review.yml, ADR-0117) into a pull request,
# when it left a fix, or a comment on the held-platforms issue or an issue of its own.
#
#   scripts/propose-catalogue-fix.sh <dir with report.md and fix.patch> <run url>
#
# The patch is applied and committed, never run: it was made by a job that read other projects' names.
set -euo pipefail

report="$1/report.md" patch="$1/fix.patch" run="$2"
verdict="$(head -1 "$report" | tr -d '`' | cut -c1-120)"
title="${verdict#*: }"
body="$(mktemp)"
{ tail -n +2 "$report"; echo; echo "Found by [catalogue-review]($run)."; } > "$body"
cat "$report" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"

if [ -s "$patch" ]; then
  if git apply --numstat "$patch" | cut -f3- | grep -qE '(^|[{/ ])\.github/|^scripts/'; then
    verdict="look: a fix that touches the workflows, not proposed"
    title="${verdict#*: }"
  else
    branch="catalogue/fix-$(date -u +%Y%m%d-%H%M)"
    git switch -q -c "$branch"
    git apply --index --binary "$patch"
    git config user.name "github-actions[bot]"
    git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
    git commit -q -m "$title" -m "Co-Authored-By: Claude <noreply@anthropic.com>"
    git push -q origin "$branch"
    printf '\nMerging it builds the catalogue again; a platform that then passes the guard is no longer held.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n' >> "$body"
    gh pr create --base main --head "$branch" --title "$title" --body-file "$body"
    # A pull request opened with a workflow's token starts no checks of its own.
    gh workflow run ci.yml --ref "$branch"
    exit 0
  fi
fi

held="Catalogue: platforms held at their last build"
number="$(gh issue list --state open --search "in:title \"$held\"" --json number,title --jq "map(select(.title == \"$held\"))[0].number // empty")"
if [ -n "$number" ]; then
  gh issue comment "$number" --body-file "$body"
elif [[ "$verdict" != fine:* ]]; then
  "$(dirname "$0")/issue-state.sh" open "Catalogue: a change to look at" "$body"
fi
