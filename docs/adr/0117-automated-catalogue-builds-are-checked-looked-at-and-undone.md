# ADR-0117: Automated catalogue builds are checked, looked at by Claude Code, and can be undone

- **Status:** Accepted, but a review can accept held counts within limits ([ADR-0127](0127-automatic-pull-requests-merge-themselves.md))
- **Date:** 2026-12-24
- **Related:** [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md),
  [ADR-0086](0086-releases-adopted-by-pull-request.md), [ADR-0116](0116-a-platform-that-got-worse-is-held.md),
  `.github/workflows/catalogue.yml`, `.github/workflows/catalogue-review.yml`, `scripts/catalogue-release.sh`

## Context

ADR-0116 holds a platform whose counts fall. An unattended build on GitHub could still go wrong:

- Without the archive.org keys it lost every En-ROMs translation, and the guard would then have held some
  forty platforms.
- A second run cancelled the first, which could be halfway through replacing the release's files.
- Only falls were judged. A change of our own once added 5,910 Amiga "games", 675 of them named "Falcon":
  floppy tracks, which every count called growth.
- A bad build that was published replaced the only good one.
- A held platform waited for a person to find the cause, which took a day of reading names.

## Decision

1. **No build without every key.** A missing secret stops the run before anything is read.
2. **Runs queue, never cancel**, and are weekly. Game lists change slowly, and each build is a chance to go wrong.
3. **Rises are judged too** (`isRise`): games past 5% (and 50) or 1,000, and three counts that should not grow:
   the most games under one name, prototype, beta or demo labels missing, and titles like raw file names. A
   platform is held for them as for a fall; `--accept-drop` lets a meant one go.
4. **Claude Code looks at what moved.** `catalogue-review.ts` lists each platform the guard refuses, or with
   a count a quarter of the way there, with samples of the files lost, joined, renamed and new.
   `catalogue-review.yml` gives Claude those and both builds' files. A fault in our import becomes a pull
   request with a test; a source that corrected itself gets the `accept_drop` value to use; a damaged source
   stays held. It never merges, accepts a drop or loosens a threshold.
5. **The job that reads names cannot write.** Names come from other projects, so Claude's job holds a
   read-only token and hands over a patch and a report. A second job commits the patch without running it,
   and refuses one that touches `.github/` or `scripts/`.
6. **The last seven builds are kept whole** in the `catalogue-builds` release, and one is put back by a manual
   run naming it (`restore`) or `scripts/catalogue-release.sh restore <build>`, with the former ids
   (ADR-0112) that lead from today's games to the restored ones.
7. **A failed build opens an issue**, closed by the next that succeeds.

## Consequences

- One Claude run after most weekly builds; none while an earlier catalogue fix is still open.
- The kept builds take about 3.5 GB of release storage, which GitHub does not count against the Actions quota.
- The next build replaces a restored one, so its cause has to be fixed, or the build paused, first.
- A gradual fault, under a quarter of the threshold each week, is seen by none of this.
