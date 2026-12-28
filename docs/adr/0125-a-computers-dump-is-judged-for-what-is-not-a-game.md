# ADR-0125: The Commodore 64's uncategorised files are judged by the build

- **Status:** Accepted
- **Date:** 2026-12-29
- **Related:** [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md), [ADR-0116](0116-a-platform-that-got-worse-is-held.md),
  `hosted/scripts/catalogue-non-games.ts`

## Context

TOSEC files everything a machine ran. Its record's category says what a file is, and `releaseKind` goes by it: a program is
dropped, a demo is kept and not listed. A record with no category is taken for a game, which on a console it is. On the
Commodore 64 most are disk magazines, music and group intros. The rest of the dump often files another copy of the same title,
or other issues of the same magazine, under a category that says so.

Read whole, the dump has 169,300 members, not the 65,535 the build stopped at, and would have listed 33,754 games. About 7,500
of those are not games; some 3,200 like them were already listed among 15,377.

## Considered

- **List only categorised games.** Loses some 1,500 real games with no category.
- **Words in the name** (`demo`, `music`). Finds few: most are named like games.
- **Judge each file by what the rest of the dump says of it.** Chosen.

## Decision

1. The catalogue build, which has the whole dump, judges each listed TOSEC file of `JUDGED_PLATFORMS` (the Commodore 64). An
   install that reads a dump itself does not.
2. A category on any of a file's records decides. `Collections`, `Public Domain` and `Coverdisks` hold both, and say nothing.
3. With none, in this order: what the rest of a numbered series is; whether LaunchBox has a game of the title; what the same title is
   filed as elsewhere; whether its publisher makes games; a word in the name. With no evidence it stays a game.
4. What is not a game becomes a `demo`, and one of a hobbyist's numbered disks of copied games a `pirate` copy. Both stay in the
   catalogue, and an owner who lists those kinds sees them.
5. A file No-Intro or Redump names is never judged. `Educational` counts as a game, as before.

## Consequences

- 26,299 are listed where 15,377 were, and 21,189 where 13,066 were with one version per game on.
- A few group releases with a game's sort of name and no other evidence are still listed, and a few real games by groups known for
  demos are not. Listing demos shows those.
- Another computer joins by its slug, once its uncategorised files have been looked at.
