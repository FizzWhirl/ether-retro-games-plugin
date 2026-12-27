# ADR-0095: Minerva's page SHA-1s, read in the catalogue build

- **Status:** Accepted (2026-12-18)
- **Date:** 2026-12-18
- **Related:** [ADR-0049](0049-trust-r-roms-sets-by-name.md) (trusted by name), [ADR-0071](0071-the-debrids-copy-of-the-listed-archive.md)
  (Minerva's exact sizes and file pages), [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md) (the
  catalogue built once), [ADR-0077](0077-the-software-library-as-copies.md) (the same pattern for the
  Software Library), `hosted/src/sources/minerva-digests.ts`, `hosted/scripts/minerva-page-scan.ts`

## Context

A Minerva file page (`/rom?id=N`) names the size and SHA-1 of the file the set's torrent holds. Since
0.60.161 a play reads at most two pages, 3 s each, so a loose file named unlike the catalogue's game
(`Evolution Skateboarding.iso` for `Evolution Skateboarding (Europe) (En,Fr,De)`) is found only when the
name lookup already finds it, and every play of such a game pays the page reads.

**Measured 2026-12-18**: 95 of the 128 r-Roms Minerva sets outside arcade listed (the other 33 are
No-Intro and Redump sets, four more CHD sets and the Total DOS Collection), then 20 pages
sampled from each kind of set holding loose files, each SHA-1 checked against catalogue-37:

| Set (r-Roms, on Minerva) | Files | Loose | Sample matching the catalogue |
|---|---|---|---|
| GameCube, Ghostware Europe (ISO) | 745 | all | 17/20 |
| GameCube, Ghostware Asia (ISO) | 303 | all | 20/20, every one already a loose archive.org copy |
| GameCube, a 7z set | 304 | 7z | 0/20 (its loose files are thumbnails) |
| Wii, a WBFS set | 1,255 | all | 0/20 |
| Saturn, PlayStation, PSP (CHD sets) | 5,000+ | all | 0/20 each |
| Wii, NKit; Wii U WUAs | | | none can be Redump's |
| Every No-Intro and Redump set listed (35: GameCube and Wii RVZ, Xbox, PS1, PS2, PS3, PSP, 3DS, DS, NES and more), a PS3 set of RARs, Dreamcast and Australian GameCube sets of ZIPs | | none | the page's SHA-1 is the archive's |

**The whole of both sets, read the same day** (745 pages, 26 minutes; the Asian item in one call), against
catalogue-37 and the test instance's set index:

| Set | Files whose SHA-1 the catalogue holds | Games | Had no source | Had only a trusted archive by name | Already a loose archive.org copy by SHA-1 |
|---|---|---|---|---|---|
| GameCube Europe | 674 of 745 | 645 | **204** | 441 | 0 |
| GameCube Asia | 303 of 303 | 289 | 0 | 0 | 289 |

Minerva's No-Intro and Redump libraries hold one ZIP a game, whose page SHA-1 is the ZIP's, never the
ROM's; the set's DAT already names the ROM (`datMatch`). So one set gains: Ghostware's European GameCube
ISOs, Redump's dumps byte for byte, most named without a region.

No Minerva endpoint names the SHA-1s in bulk (`/rom?id=N&format=json` gives the size and magnet). An
`Internet Archive/<uploader>/<item>/` set mirrors an archive.org item, and where that item still answers,
its `/metadata` names every file's SHA-1 in one call; they equal the pages' (20 of 20 on the Asian
GameCube item). The European item is dark.

## Decision

1. **The catalogue build reads the pages**, not the install: `scripts/minerva-page-scan.ts`, run by
   `scripts/build-catalogue-local.sh` before the build, for the sets `MINERVA_PAGE_SETS` names. Its scan
   (`minerva-pages.json.gz`, kept in `~/.ether-test/catalogue/minerva-pages` and the `minerva-pages`
   release) holds each listed loose row's page id, name, listed size, exact size and SHA-1. A row is read
   again only when its id, name or listed size changed; a row no longer listed is dropped. A mirrored
   item that answers is read in one `/metadata` call; the rest one page every 1.5 s, a 429 waited out,
   and reading stops at `--page-minutes` and goes on in the next build.
2. **The build publishes `<slug>.minerva.json`**: `[set, name, size, sha1]` for each scanned file whose
   SHA-1 the platform's catalogue accepts (any kind, `altSha1` too), named in `catalogue.json`'s entry
   with its hash.
3. **An install folds it into its Minerva index** (`minerva:v5:`): a set's file gets `sha1` when the
   index is built (`MinervaProvider.build`, the file downloaded and checked by its hash as the library
   file is). A play then offers a file whose `sha1` the catalogue accepts, whatever it is called, before
   any name match and with no page read, declaring the catalogue's SHA-1, which Ether checks again.
4. **1G1R counts it as held** (`indexHoldings`): with Minerva on, a release whose SHA-1 a harvested file
   carries is one the install holds, so `preferSourced` keeps it.
5. **Import format 38**, reaching only `MINERVA_PAGE_SETS`' platforms: the import is unchanged; the
   format moves so installs adopt the release that holds the file. CI-built data, so no integration
   switch: Minerva's own switch already covers it.

## Consequences

- A European GameCube game named without its region on Minerva is served on its checksum instead of
  being refused by the trusted match or costing two page reads a play.
- The provider order is unchanged: archive.org's copy is still asked first, and Minerva's checksum copy
  answers where archive.org has none or its copy fails. Asking the debrid first for a checksum copy is a
  separate decision.
- A new set is one row in `MINERVA_PAGE_SETS` after a 20-page sample shows it holds the catalogue's dumps.
- Minerva is one small host: the first scan of the European set was 745 pages, 26 minutes, once.
- 204 European GameCube games gain their first source, 441 a checksum copy beside the archive.org
  archive they were matched to by name, and the 289 Asian games a debrid copy of the loose file
  archive.org already serves.

## Tests

`test/minerva-digests.test.ts`: a digest file's shape; the platforms that have one; a harvested file
served for a game whose title names nothing in the set, declaring the catalogue's SHA-1, with no page
read; another SHA-1 not offered; the index built without them, saying why, when the file cannot be had;
1G1R's holdings counting the file; the scan reading only new or changed rows, dropping gone ones, and
taking a mirrored item's SHA-1s in one call.
