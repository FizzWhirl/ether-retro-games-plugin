# ADR-0099: Arcade is FinalBurn Neo's games, each its full non-merged ZIP

- **Status:** Accepted
- **Date:** 2026-12-19
- **Amends:** [ADR-0058](0058-one-file-a-game.md) decision 6 (an arcade game is no longer a set of chips
  laid out as a ZIP: it is one file, the set's own ZIP)
- **Related:** [ADR-0049](0049-trust-r-roms-sets-by-name.md) (r-Roms sets),
  [ADR-0095](0095-minerva-page-sha1s-read-in-the-catalogue-build.md) (Minerva SHA-1s harvested by the build),
  [ADR-0096](0096-dos-from-the-total-dos-collection.md) (a catalogue read from an archive.org item's file list),
  `hosted/src/sources/item-files.ts`, issue #42

## Context

Arcade was built from MAME's `neogeo` software list alone, so CPS1, CPS2, CPS3 and the rest of arcade were
missing, although the `cps1`, `cps2`, `cps3`, `neogeoaes` and `neogeomvs` platforms said their games were
in the arcade catalogue.

**The core the handhelds run** (read 2026-12-19). Argosy 3.8.0 (`68d5883ed`, `EmulatorRegistry.kt`) runs
`arcade`, `cps1`, `cps2`, `cps3` and `neogeo` on the built-in FinalBurn Neo core by default, and keeps
those platforms' ZIPs packed (`ZipExtractor.kt`, `ZIP_AS_ROM_PLATFORMS`). Grout (`a01f68c`,
`cfw/*/data/save_directories.json`) saves arcade for FinalBurn Neo on MinUI and NextUI (`FBN`, their only
arcade core), and lists it among the cores of Allium, Koriki, Leaf, muOS, Onion, Spruce and TrimUI.

**The sets r-Roms names** on its arcade page: FinalBurn Neo's nightly split set (one
19.7 GB ZIP of ZIPs), FinalBurn Neo 1.0.0.2 (`fbneo`, no ROMs on archive.org), and **"FinalBurn Neo Arcade
ROM Set (Full Non-Merged)"** (`fbnarcade-fullnonmerged`), each on archive.org and Minerva. Measured
2026-12-19 on the last:

- 7,719 ZIPs under `arcade/`, 46 GB, one per set, named by short name (`ddtod.zip`). archive.org's file
  list gives each its size, CRC-32, MD5 and SHA-1.
- **The item is limited to signed-in accounts** (`access-restricted-item`; each file `private`): a
  download answers 403 anonymously and 200 with the owner's account (one 10,767,266-byte ZIP, the
  listed SHA-1). Minerva's mirror (`Internet Archive/chadmaster/fbnarcade-fullnonmerged/arcade/`) lists
  all 7,719, and 9 sampled file pages named the item's SHA-1.
- **A public MAME full set holds most of the same ZIPs.** `arcade_arquivista.exe` (MAME's full set,
  42,664 ZIPs, public) has 5,535 of the catalogue's ZIPs byte for byte. Its ZIP of a Neo Geo game differs:
  for the three compared it holds every chip of the game's own and 33 of FinalBurn Neo's 37
  `neogeo` BIOS chips (not the optional `neo-po`, `neo-epo`, `neodebug`, `neopen`). Before this change,
  arcade was MAME's Neo Geo list (307 sets), and 281 of them had a `<short name>.zip` anyone may download
  (285 with an account).
- Full non-merged means each ZIP holds its parent's and its BIOS's chips: one Neo Geo ZIP holds 47 files for
  the DAT's 46 roms, 37 of them the `neogeo` BIOS's.

FinalBurn Neo's own DAT (`dats/FinalBurn Neo (ClrMame Pro XML, Arcade only).dat`, libretro's fork; no
release tag since v1.0.0.02 in 2021, so pinned to commit `a797f943`, 2026-12-17) lists 9,262 sets, 31 of
them BIOS sets (`isbios`), each with its description, `cloneof` and `romof`, and its chips' CRC-32 and
size; no SHA-1. 7,662 of the item's ZIPs are sets it names; 57 are not (renamed or dropped since 2021,
and 14 BIOS sets); 1,569 of its sets are newer than the item. 306 of the matched ZIPs hold fewer files
than the DAT names roms, so they may lack a chip a newer FinalBurn Neo wants.

## Decision

1. **Arcade's catalogue is the item's file list, named by FinalBurn Neo's DAT.** `dat-sources.json` pins
   `arcade` to `archiveorg_files` (`fbnarcade-fullnonmerged`, prefix `arcade/`) with `titles`, the DAT
   (new source `fbneo`). The import reads the DAT's sets first (`readSetTitles`), then keeps each ZIP whose
   short name the DAT lists and is no BIOS set, as a game of that one file (`itemSetRecord`): titled by
   the set's description, its set name and parent the DAT's, its file the ZIP by archive.org's SHA-1. The
   platform's records are named as MAME's (`names: "mame"`), as FinalBurn Neo names its sets.
2. **The game is the ZIP, served as it is**, as a DOS game is (`zipGames`): no chips are laid out, and the
   ZIP plays alone because its parent's and BIOS's chips are inside. The BIOS ZIPs (`neogeo.zip`,
   `pgm.zip` and the rest) stay offered as the platform's firmware, as before.
3. **The copies are archive.org's first.** The arcade set index finds the catalogue's ZIP by SHA-1 in
   the item (with an account) or in any other arcade set holding it, such as MAME's public full set.
   `alternates` pins that public set's file list: for a game that loads a BIOS (`romof` reaching an
   `isbios` set), its `<short name>.zip`, when not the catalogue's, is the game's `altSha1`, so a play
   with no account and no debrid still finds a direct copy. A game with no BIOS takes none: two ZIPs of
   it that differ are two dumps.
4. **Minerva is a further copy.** The set is in `MINERVA_PAGE_SETS`; its SHA-1s come from one read of the
   mirrored item's `/metadata` (`minerva-page-scan.ts`, which on a `zipGames` platform keeps the ZIPs),
   so a play serves the file on the catalogue's checksum. A Minerva file that is the catalogue's file
   itself on such a platform is served whole, under `application/zip` and with no member
   (`wholeFile`), which Ether checks against the catalogue's SHA-1.
5. `INGEST_FORMAT` 40, for `arcade` only.

## Consequences

- Arcade lists FinalBurn Neo's CPS1, CPS2, CPS3, Neo Geo, PGM and other boards' games, 7,662 sets before
  the owner's kinds and 1G1R; the `cps1`, `cps2`, `cps3`, `neogeoaes` and `neogeomvs` descriptions are true.
- Measured with the plugin's own set index and digest lookup (`scripts/arcade_direct_probe.ts`, four
  arcade items, 2026-12-19): all 7,662 games have a direct archive.org copy, 5,447 that anyone may
  download and 2,215 only with an account; 509 games carry a MAME alternate. Of the 281 Neo Geo sets
  that had a public copy before, 280 are listed and 276 keep one (the one checked resolves to
  its ZIP in `arcade_arquivista.exe`, the same file as before). The Minerva torrent is a further source;
  whether a debrid holds it is that debrid's matter.
- An alternate ZIP lacks the four optional Neo Geo BIOS chips; a player choosing one of those BIOSes
  needs the catalogue's own ZIP.
- A set newer than the 2021 item is not listed: no copy of it is known.
- A ZIP missing a chip a newer FinalBurn Neo wants is listed and may not start; which of the 306 do is not
  measured.
- MAME's Neo Geo sets with MAME's names (and chips laid out as a ZIP) are gone; a player using a MAME core
  for arcade on Grout gets FinalBurn Neo's sets, which MAME may not load.
- Not yet seen: the catalogue on the test instance, and a game downloaded and launched.
