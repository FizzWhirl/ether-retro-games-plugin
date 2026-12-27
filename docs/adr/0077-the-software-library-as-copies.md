# ADR-0077: The Internet Archive's Software Library as copies, read in the catalogue build

- **Status:** Accepted (2026-12-11)
- **Date:** 2026-12-11
- **Related:** [ADR-0032](0032-stream-what-a-published-digest-proves.md) (loose files by digest),
  [ADR-0041](0041-games-inside-tosec-packs.md) (TOSEC packs), [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md)
  (the catalogue built once), `hosted/src/sources/software-library.ts`,
  `hosted/scripts/software-library-scan.ts`, `hosted/src/providers/set-index-build.ts`

## Context

The owner chose (2026-12-11) to pin C64 to the Hasheous dump, which holds TOSEC's disks and tapes. In
Node that is 79,787 games, 15,305 of them in the default kinds, about 13,550 titles, against 2,921
titles from MAME's cartridge list and No-Intro.

Most of those titles have no copy the plugin can reach. The archive.org sets the set index finds for
C64 are No-Intro sets, about 7,700 files, which match about 2,600 of the new titles by name. TOSEC's
own C64 uploads on archive.org are one zip per platform: 19.7 GB for 2016, 7 GB for 2012. Listing the
2016 one took over five minutes and returned 172 MB, far past the 10 MiB and 10 s the pack reader
allows (ADR-0041).

archive.org holds the same dumps a second way: the Software Library, one item per file, with the
original `.d64` or `.adf` and its SHA-1 (`softwarelibrary_c64`, 102,322 items). The set index cannot
read it, because a set names its archives after the games and this is a collection of items. Reading it
is one `/metadata` call an item, about ten a second from one client (measured: sixteen readers and
thirty-two read at the same rate): three hours for C64.

**Measured (2026-12-11)** by matching each library's item names against the catalogue's file names
(default kinds), then checking the SHA-1 of 40 random matches a platform against archive.org's lists:

| Platform | Titles | Exact file in the library | SHA-1 of 40 |
| --- | --- | --- | --- |
| C64 | 13,550 | 6,274 | 39 |
| Amstrad CPC | 2,462 | 1,815 | 40 |
| Amiga | 12,019 | 1,893 | 38 |
| Atari 8-bit | 3,783 | 2,180 | 38 (already read as a TOSEC pack) |
| ZX81 | 891 | 814 | 40 (already read as a TOSEC pack) |
| Atari ST | 7,277 | 243 | 24 (most items are zipped hard-disk installs) |
| ZX Spectrum | 2,411 | 1,030 by name | 0 (`.z80` snapshots against the catalogue's `.tzx` tapes) |

## Decision

1. **The catalogue build reads the library**, not the install. `scripts/software-library-scan.ts`
   lists each collection through archive.org's scrape API and reads each item's `/metadata`, keeping
   its original loose files with a SHA-1 (`loosesOf`, the rule a set's loose files follow). A scan is
   resumed: an item read is not read again, one the collection no longer lists is dropped, and reading
   stops at a deadline (35 minutes a build). The scans live in a release of their own,
   `software-library`, which no import format owns, so a format bump does not start them over.
2. **The build publishes what the catalogue can use.** For each platform with a library
   (`SOFTWARE_LIBRARY`: C64, Amstrad CPC, Amiga), `scripts/build-catalogue.ts` keeps the scanned files
   whose SHA-1 the platform's catalogue holds, any kind, and writes `<slug>.library.json` beside the
   platform's index, named with its SHA-256 in `catalogue.json`.
3. **An install reads it into the platform's digest buckets.** The set index build lists the library
   as one more entry after the archive.org sets; reading it downloads the file, checks its hash, and
   stores it as a part whose files each keep their own item. At publish every item is an undated set
   of loose files, so a game's file found in a dated set is served from the set, and one only the
   library holds plays from its item by range (ADR-0032). The platforms' index revision is raised to 5,
   so their indexes are built again once.
4. **Only where the hashes match.** ZX Spectrum, Atari ST and Sharp X68000 are left out: their library
   items are other dumps. Atari 8-bit and ZX81 already read TOSEC's packs.
5. **C64's dump is read only in Node.** It has 163,414 files, past Ether's default of 65,535 members an
   archive, so an install adopts C64 from the built catalogue; building it itself needs the owner to
   raise "Files per archive", which the refusal says. `test/limits.test.ts` names it as the one dump
   past the allowance.

## Consequences

- A C64, CPC or Amiga game the library holds is proven by SHA-1 and streamed from its own item, with
  nothing downloaded first: a `.d64` is 174,848 bytes.
- The first C64 scan spans several builds; until it ends, the library file holds what was read.
- A library item changed after it was read is not read again. A file whose SHA-1 no longer matches is
  refused by Ether's check, as any stale copy is.
- Until the repository is public, an install cannot download the catalogue release, so it has no
  library file and indexes C64 without it.
