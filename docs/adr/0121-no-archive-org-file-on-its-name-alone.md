# ADR-0121: No archive.org file is offered on its name alone

- **Status:** Accepted
- **Date:** 2026-12-25
- **Supersedes:** [ADR-0010](0010-stream-unverified-as-last-resort.md) for archive.org. Its addenda on Minerva's files stand.

## Context

ADR-0010 offered an archive.org file nothing could verify, when its name was close enough, as the last tier of a
resolve. Since searching moved to a job, that answer reached nobody: the job found the file and recorded no source,
because playback answers only from what a job proved.

Making it work was measured first, 2026-12-25, on the test install. Of 90,975 published games, 9,039 have no copy in any
source the plugin knows. 160 of those, taken at random, were searched for on archive.org with the plugin's own searches
(for a game of several files, its first file):

| Found | Games |
| --- | --- |
| The catalogued file, by its published checksum (the tier before, which stays) | 4 |
| A loose file of the right name that publishes no checksum | 0 |
| An archive whose name passed the 0.9 floor | 2, neither holding a file of the game's format |

- archive.org publishes a checksum for nearly every file, so a file is known right or known wrong, and rarely unknown.
- Ether checks the checksum a source declares as it serves it, so another dump would be refused at the end of the download.
- None in 160 leaves at most about 2% of the games without a copy (95% confidence).

## Decision

The tier is removed: the loose file, the archive too large to download, and the member of an archive chosen by name.
A resolve that verified nothing answers no source, and its reasons say what each tier found.

These stay: the search by published checksum, a trusted set's copy chosen by name
([ADR-0049](0049-trust-r-roms-sets-by-name.md)), and Minerva's unlisted files, offered last with the catalogue's checksum for
Ether to check.

## Consequences

- No game loses a copy, since the tier's answer was never served.
- A job no longer opens an archive a second time for an answer nobody receives.
