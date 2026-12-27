# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- Create: `gh issue create --title "..." --body "..."`; use a heredoc for multi-line bodies.
- Read: `gh issue view <number> --json number,title,body,labels,comments`.
- List: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'`, with appropriate filters.
- Sub-issues: use `gh issue create --parent <parent> ...` or `gh issue edit <parent> --add-sub-issue <child>`; otherwise note `Part of #<parent>` in the child body.
- Blocking: use GitHub native issue dependencies (`gh issue edit <child> --add-blocked-by <blocker>` where supported); otherwise put `Blocked by: #<n>` in the issue body.
- Comment: `gh issue comment <number> --body "..."`.
- Labels: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`.
- Close: comment with the explanation, then `gh issue close <number>`.

Infer the repo from `git remote -v`. Before creating an issue, confirm the target is `FizzWhirl/ether-retro-games-plugin` with `gh repo view --json nameWithOwner`; only file issues in the user's repo.

## Pull requests as a triage surface

**PRs as a request surface: no.** Set to `yes` only if this repo decides to triage external PRs as feature requests.

## Tracker operations

When a skill says to publish to the issue tracker, create a GitHub issue. When it says to fetch a ticket, read the corresponding issue with `gh issue view`.
