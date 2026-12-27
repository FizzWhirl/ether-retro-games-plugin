# ADR-0123: Claude Code looks at upstream drift once, and automatic pull requests are assigned

- **Status:** Accepted
- **Date:** 2026-12-28
- **Related:** [ADR-0086](0086-releases-adopted-by-pull-request.md),
  [ADR-0117](0117-automated-catalogue-builds-are-checked-looked-at-and-undone.md),
  `.github/workflows/upstream-drift.yml`, `scripts/propose-fix.sh`

## Context

The daily drift check opened an issue when r-Roms read differently, and then waited for a person. Nobody was
told: a workflow's issues and pull requests notify only people who watch the repository, or are assigned.

## Decision

1. **Claude Code looks at r-Roms drift**, as it does at a catalogue build: a job that can only read leaves a
   patch and a report, and a second job commits the patch without running it. It merges nothing.
2. **Once per difference.** The report ends with a mark made of the fields that differ, not their values. While
   the open issue holds the same mark, or a `drift/` pull request is open, no further run starts. A run by hand
   with `look` set looks again.
3. **Every automatic pull request is assigned to the owner**, Dependabot's included, which notifies them.
   Issues are not: the owner asked for pull requests only (2026-12-28).
4. **Minerva stays a check by hand.** It refuses GitHub's machines, and its robots.txt refuses Claude's
   crawlers, so no job here reads it.

## Consequences

- A quiet day costs no tokens. A difference costs one run of at most 80 turns.
- When Claude finds something only a person can decide, it says so on the issue, which notifies nobody.
- A look that fails is not repeated by itself; its failed run says so.
