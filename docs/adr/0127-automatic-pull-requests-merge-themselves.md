# ADR-0127: Automatic pull requests merge themselves, and the owner approves releases

- **Status:** Accepted
- **Date:** 2026-12-29
- **Related:** changes [ADR-0086](0086-releases-adopted-by-pull-request.md) decision 3,
  [ADR-0117](0117-automated-catalogue-builds-are-checked-looked-at-and-undone.md) decision 4 and
  [ADR-0123](0123-claude-code-looks-at-drift-once.md) decision 3; `.github/workflows/auto-merge.yml`,
  `.github/workflows/release-pr.yml`, `hosted/scripts/auto-merge.ts`, `hosted/scripts/release-pr.ts`

## Context

Workflows open pull requests for new Ether, Grout, Argosy and RomM releases, for faults in the catalogue and in pages the
plugin reads, and Dependabot for tools. Each waited for the owner, who asked to be told of releases only.

The first automatic catalogue fix passed every check and still had seven faults, which only a second, separate reading found.
So passing checks are not enough to merge on.

## Decision

1. **A second Claude Code reads each automatic pull request**, when its checks and any work on its branch have
   finished. `ci` starts the reading when it ends on a branch a workflow started it on, and each reading starts the next (since
   2027-01-01: a schedule of every 15 minutes was started 3 to 8 hours apart, and is kept for what those miss). It did not write the change, is told to prove it wrong, and may mend it. A mended change is read again; after two
   fixes it is the owner's. So is one whose review failed twice, that conflicts with main, or that GitHub refuses to merge.
2. **Fixed rules decide what a review may merge** (`ownersReasons`). They list the paths it may: the plugin's source and tests, the
   catalogue build, the compatibility tests, docs, the vendored schema and the pins. A change to any other path goes to the owner unread, since a
   review runs what a branch holds. So, whatever the review says, does one with a new address, reading the environment or
   running code, fewer or skipped tests or assertions, an upgrade test touched, more of the manifest than `minEther`, README words other than versions, a new
   catalogue format, a major version of a tool, or more than 1,500 lines. The rules run from main, so a branch cannot change
   those it is judged by.
3. **The job that runs a branch's code can only read**, as in ADR-0117. Others commit its patch and merge, and run none of it.
4. **The owner is assigned only what needs them**, with the one question to answer.
5. **Held catalogue counts can be accepted** when the review finds them right: only counts that are held, none that moved by more than a
   quarter or fell to nothing, and once per issue.
6. **One release pull request, at most once a week.** It holds everything merged since the last release. Merging it tags and publishes the
   version; closing it waits a week. A fix without which the plugin fails for players with a current Ether or client is
   offered at once. The catalogue reaches installs without a release (ADR-0076).
7. **The repository variable `AUTO_MERGE`** turns it on (`on`). Without it nothing is read or merged by itself, and a run by hand
   says what it would do.

8. **The `gate` of a run started by a workflow is also posted as a status.** GitHub starts no checks for a pull request that a
   workflow opened, and does not count one started by hand: tried on 2026-12-29, such a pull request stayed blocked with a
   green run and was let through by the status.

## Considered

- **GitHub's own auto-merge.** It merges when checks pass, which the first fix did.
- **The author's Claude reviewing itself.** It had called that fix finished.
- **Reading a change after any workflow finishes (`workflow_run`).** A run started that way carries whoever caused it, anyone's
  comment or fork included. `ci` starts one only when a workflow, or someone who can write here, started it.
- **Releasing by itself too.** An install takes a release without its owner reading it, and a bad one cannot be recalled.

## Consequences

- Each automatic pull request costs one more Claude run, and another for each fix.
- Nothing tries a merged change on a running Ether or a device before a release. The release pull request says so.
- The rules read a diff by pattern, so they catch a mistake and not a determined author. What bounds the plugin itself is the
  manifest: Ether lets it reach only the hosts listed there, which no review can change.
- GitHub emails the owner when a scheduled run fails, and not when one a workflow started does. The next scheduled one tries again.
- Updates to workflow actions stay the owner's, monthly in one pull request: a workflow's token may not change workflows.
- A merge main regrets is reverted like any other, and no install has it before the next release. A catalogue change does reach
  installs at the next build: the guard (ADR-0116) holds what got worse, and the kept builds put it back.
