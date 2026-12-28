# ADR-0126: A home computer's releases are told apart by publisher

- **Status:** Accepted
- **Date:** 2026-12-29
- **Related:** [ADR-0112](0112-what-an-upgrade-keeps-from-v1.md), [ADR-0116](0116-a-platform-that-got-worse-is-held.md),
  [ADR-0125](0125-a-computers-dump-is-judged-for-what-is-not-a-game.md), `hosted/src/sources/merge.ts`

## Context

TOSEC names a file by title, date and publisher, and the merge kept only the title and tags No-Intro would write. On a console
that is enough. On a home computer one title is often several unrelated programs: the Commodore 64's `Battle` is seven. They
were listed as one game with the others as accepted copies, so a download could be a different game from the one shown.

The same merge took whichever file the source listed first. The Commodore 64's list changes order between builds, so a game
moved between its disk and its tape, and gained or lost No-Intro's name and region. Listing the source's games the other way
round changed 2,668 of 26,199.

## Decision

For platforms whose `media` is `floppy`, and no others:

1. **Two publishers of one title are two games.** The one with the earliest release keeps the plain name, and of two, the one with
   more files. The others add theirs: `Battle (Publisher)`. Two spellings are one publisher when a company of one begins
   with the whole of a company of the other, leaving out words such as `Software` and `Ltd`. An unknown publisher keeps the
   plain name.
2. **The platform's order of forms chooses the file**, a disk before a tape, then the file's name. The others stay copies.
3. **A better authority names a game it lists any file of**, a copy or one side of a set included, when its name says nothing more
   than a region and no other game has it. Its file is taken only when it is as good a form, and never when it is one side of a set.
4. **A file in a form the platform does not name (`.nib`) gives way to one it does.** With no other file it stays listed,
   since RetroArch's VICE plays it.

## Considered

- **Every publisher in every name.** Consistent, but renames nearly every computer game for the few titles that collide.
- **The same rules on consoles.** Their TOSEC names spell a publisher several ways for one game, and few titles collide.
- **Keeping MAME's cartridge chips** (`.80`, `.u1`) beside a TOSEC release of the title. They are raw chips no emulator core
  here loads, so nothing playable is lost.

## Consequences

- Measured on the same sources: the Commodore 64 lists 29,092 where it listed 26,304, and 21,144 where 21,189 with one version per game on.
  The Amiga gains 37, the Atari ST 74 and the Atari 8-bit 96. The 54 platforms that are not home computers are unchanged.
- Listing the Commodore 64's games the other way round changes 165, from 2,668.
- 838 Commodore 64 files that named a game are now a copy or replaced by a better file, and 482 games' ids are gone. A viewer's saves
  follow 481 of them (ADR-0112), to the game that holds the file itself, not to one that held it as a copy.
- Two unrelated programs by one publisher, or by none TOSEC knows, still join.
