# ADR-0123: Claude Code looks at upstream drift once, and automatic pull requests are assigned

- **Status:** Accepted, but decision 3 is replaced: the owner is assigned only what needs them ([ADR-0127](0127-automatic-pull-requests-merge-themselves.md))
- **Date:** 2026-12-28
- **Related:** [ADR-0086](0086-releases-adopted-by-pull-request.md),
  [ADR-0117](0117-automated-catalogue-builds-are-checked-looked-at-and-undone.md),
  `.github/workflows/upstream-drift.yml`, `scripts/propose-fix.sh`

## Context

The daily drift check opened an issue when r-Roms read differently, and then waited for a person. Nobody was
told: a workflow's issues and pull requests notify only people who watch the repository, or are assigned.

## Decision

1. **Claude Code looks at drift**, as it does at a catalogue build: a job that can only read leaves a
   patch and a report, and a second job commits the patch without running it. It merges nothing.
2. **Once per difference.** The report ends with a mark made of the fields that differ, not their values. While
   the open issue holds the same mark, or a `drift/` pull request is open, no further run starts. A run by hand
   with `look` set looks again.
3. **Every automatic pull request is assigned to the owner**, Dependabot's included, which notifies them.
   Issues are not: the owner asked for pull requests only (2026-12-28).
4. **Minerva is read from a home connection, and the report is sent here.** It refuses GitHub's machines, and
   its robots.txt refuses Claude's crawlers, so no job here reads it. A daily job at home runs the check and
   starts this workflow with the report, using a token that can only run this repository's workflows. The
   report lists the tags of a page that differs, without its text, for Claude to work from.

## Consequences

- A quiet day costs no tokens. A difference costs one run of at most 80 turns.
- When Claude finds something only a person can decide, it says so on the issue, which notifies nobody.
- Claude cannot try a Minerva fix against the live pages: the next daily report does that.
- A daily report that stops coming is seen by nobody.
- A look that fails is not repeated by itself; its failed run says so.
