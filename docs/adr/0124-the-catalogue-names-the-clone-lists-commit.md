# ADR-0124: The catalogue names the commit the clone lists are read from

- **Status:** Accepted
- **Date:** 2026-12-28
- **Related:** [ADR-0012](0012-one-game-one-rom.md), [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md),
  [ADR-0117](0117-automated-catalogue-builds-are-checked-looked-at-and-undone.md),
  `hosted/scripts/catalogue-clone-lists.ts`

## Context

One version per game groups releases by retool's clone lists, which every install fetched from the repository's `main`
once a week. An upstream edit reached every install within a week, tested by nobody: a list emptied or renamed there
would have regrouped a library overnight. Its code said the lists were pinned; they were not.

Retool's groupings change a few times a year. Its copy of RetroAchievements' lists, read since the same day, changes
every week.

## Considered

- **`main`**, as before: always current, never checked, and no way back.
- **A commit in the plugin**: checked by the tests, but it reaches an install only with a plugin release, and somebody has
  to move it. The lists would age between releases.
- **The lists copied into the catalogue**: checked and automatic, but 55 more files a build, and redistributed.
- **A commit named by the catalogue.** Chosen.

## Decision

1. `catalogue.json` names the commit (`cloneLists`), and an install reads its lists there. The plugin carries a commit
   of its own only for an install whose catalogue names none.
2. **The weekly build moves it.** It keeps a commit for four weeks, then tries the newest on the games it has just built.
   It is taken when every list still reads, none lost more than a tenth, and no platform's chosen releases changed by
   more than 5%. A change of 25 or fewer never counts, unless a part of a list is gone whole.
3. **One refused is reported and tried again at the next build**: an issue gives the reasons, and running the build with
   `accept_drop: clone-lists` takes it, unless a list cannot be read there. A build whose check cannot run names the commit held, and is not stopped.
4. A list is fetched again only when the commit changes, not every week.

## Consequences

- Putting an earlier catalogue build back puts its lists back too, unless it was made before this and names no commit.
- A correction made upstream arrives within about five weeks. Tried by hand over the five weeks to 2026-12-28, 16 chosen
  releases change; over the ten months from 2026-03-01, 116.
- Four weeks, not one, because a platform whose lists changed has its releases chosen again on every install, which takes
  minutes on a large one.
