# ADR-0075: One catalogue from every provider

- **Status:** Accepted
- **Date:** 2026-12-09
- **Related:** [DAT study](../audits/2026-12-09-dat-sources.md) (owner's decisions 2, 5 and 7),
  [ADR-0039](0039-cartridge-catalogues-from-no-intro.md) (No-Intro for cartridges), `hosted/src/sources/merge.ts`

## Context

A platform's catalogue came from one source: one Hasheous label of its dump (No-Intro, Redump or
TOSEC, whichever the converter chose for each game) or one pinned DAT. Games the chosen source lacks
were missing, however many other providers list them: Atari ST was pinned to No-Intro and listed 433
of the 7,000-odd games TOSEC holds, and NES missed every TOSEC-only release. A second good dump of a
listed release was thrown away, so a copy matching it could not be proven.

## Decision

1. **Every provider is merged per platform.** The primary source's records come first; then a Hasheous
   dump's unchosen trusted records (No-Intro, Redump, TOSEC; MAME's CHDs are not files a client plays)
   and each further source pinned for the platform (`also` in `dat-sources.json`: libretro's No-Intro
   and Redump DATs, MAME software lists).
2. **One dump is one hash; a release is its canonical name.** A dump already listed adds nothing. A new
   dump of a one-file release already listed (same size) is another accepted copy (`altSha1`), not
   another game. A release no one has listed is added. TOSEC names are compared in No-Intro's shape
   (date and publisher dropped, country codes as regions, `Rev PRG1` as `Rev 1`), regions as a set,
   language tags and `(Unl)` ignored; a revision, status or flag tells releases apart.
3. **Named by the best authority:** No-Intro, then Redump, MAME, TOSEC, libretro. A better authority's
   record of a one-file game already listed renames it.
4. **A name-trusted copy of another kind is refused** (owner's decision 5): a bad dump, hack, pirate
   copy, trainer or fan translation of the release is not served for it unchecked.
5. **A further source that cannot be read is left out of that import**, not the platform.

ADR-0039's choice of No-Intro's file shape for cartridges stands (`ONE_FILE_PER_GAME`); it is the first
source, and the merge only adds to it. Atari ST is no longer pinned to No-Intro's label.

## Consequences

- Measured offline on the cached dumps (2026-12-09, default kinds): NES 5,320 to 7,710 games (2,339
  from TOSEC, most of them fan translations; 1,787 more accepted copies), Atari ST 433 to 7,754, Atari
  8-bit 5,673, WonderSwan 165 to 305.
- A platform with further sources downloads each once an import (libretro's largest DAT is 4 MB).
- Built with it (0.60.45):
  - **a homebrew's development builds fold** to its newest (`foldBuilds`): a release before any
    prototype or beta, then the highest version, build number and date; only names No-Intro tags
    `(Aftermarket)` or `(Homebrew)`, so a commercial game's prototype stays its own entry;
  - **the 1G1R translation rule** (`translationRank` in `intake/one-game-one-rom.ts`): an official
    release that suits the owner ranks first, then a translation into a preferred language (the owner's
    languages, else those of their regions), then an official release that does not suit, then any
    other translation. Whether an official release suits reads retool's metadata for its languages
    when its name tags none (*amended 2026-12-18*: language first, an undub counts as an English fan
    work, and the owner may put fan work before an official release in their language; ADR-0012);
  - **retool's lists for every platform it covers**, several to a platform where retool splits one of
    ours (`MORE_CLONE_LISTS`), with each list's language metadata stored beside it.

## Amendment 2026-12-12: every accepted copy declared to Ether (#23)

Ether v0.4.0 takes lists of accepted digests on a playable source (`sha1s`, `crc32s`, `sha256s`, at most
64 each; ether#1331, contract "Accepted-digest lists on a playable source"), so a copy of an `altSha1`
dump is no longer refused by a source that named only the record's. `sources/declared.ts` writes the
lists and the scalar `sha1`/`crc32` are gone from the plugin's sources:

- **SHA-1s: the record's, then every `altSha1`**, at most 64, the record's never the one cut.
- **CRC32 only for a file with one accepted dump.** Ether checks each kind on its own, so a dump listed
  with a SHA-1 and no CRC32 fails whenever any CRC32 is declared. The merge keeps another dump as its
  SHA-1 alone, so a file with alternates declares no CRC32; its SHA-1s are the stronger check anyway.
  No SHA-256 is declared: the catalogue holds none.
- **`size` is one value, so a file with several accepted dumps declares no catalogue size.** An exact
  `size` refuses every dump of another size, and the merge does not keep another dump's size (it folds
  only same-size dumps where both sizes are known, but a TOSEC `[a]` or a record without a size is not
  checked). The SHA-1 a copy must match fixes its length anyway. A size the source has of its own (a
  range's remote length, a member's, an indexer release's file picked at the catalogue's size) stays,
  since that is the copy's.
- **A copy whose own digest is known declares it alone**: a copy matched to the record's SHA-1 declares
  the record's SHA-1 and CRC32, one matched to an alternate that SHA-1 only. Every other source (an
  unverified or name-matched file, a Minerva release, an indexer's release) declares every accepted dump.

An indexer search remembers its sources, so its key moved to `indexers:v2:<sha1>`.
