# ADR-0096: DOS games from the Total DOS Collection, served as their ZIPs

- **Status:** Accepted (2026-12-18)
- **Date:** 2026-12-18
- **Related:** [ADR-0032](0032-stream-what-a-published-digest-proves.md) (a published SHA-1 proves a file),
  [ADR-0049](0049-trust-r-roms-sets-by-name.md) (r-Roms sets), [ADR-0070](0070-the-listing-names-the-quicker-copy.md)
  (the listed copy), [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md) (the catalogue built once),
  [ADR-0081](0081-metadata-built-into-the-catalogue.md) (metadata in the build), `hosted/src/sources/item-files.ts`,
  the [DAT sources study](../audits/2026-12-09-dat-sources.md) (which left DOS until after v1)

## Context

DOS had no catalogue: `dat-sources.json` said "decided after v1", and the DAT study put it in its
"after v1" list. **The owner brought it forward on 2026-12-18.**

r-Roms names one DOS set, the Total DOS Collection (`Total_DOS_Collection_Release_16_March_2019`), and
the r-Roms index already gives it to `dos`. Measured 2026-12-18 from archive.org's file list of the item
(`<item>_files.xml`, 3.2 MB):

- 8,598 files; `Games/Files/<year>/` holds **7,595 game ZIPs**. The rest are cheats (359), cracks (278),
  images (187 CDs and 2 PCjr cartridges, `Games/Images/`), source code (161) and the collection's own art and metadata.
- archive.org gives every file its size, CRC-32, MD5 and SHA-1.
- The names are TOSEC's, with the collection's genre list last and, for a disk copy (`[DC]`), the
  image's form before `.zip`: `Ghosthunter (De) (1988)(Roman Pfneudl) [Action].zip`,
  `Mouser (PCjr) [DC] (1983)(IBM) [Action].jrc.zip`. Dump flags (`[a1]` 494, `[h1]` 185, `[b1]` 134,
  `[tr Ru]`), languages (`(De)` 402, `(Es)` 282, `(Fr)` 191), versions and `(Installer)` (483) are in
  the name.

No DAT lists these ZIPs. libretro's `dat/DOS.dat` lists the executables inside games (24,631 records,
CRC-32 only). Hasheous's `Microsoft DOS` dump (27,164 games, 291 MB) holds 3 of the item's SHA-1s.

**What the clients do with a DOS ZIP** (read 2026-12-18):

- **Argosy** 3.8.0 (`68d5883ed`): `dos` takes `zip` among its forms (`PlatformDefinitions.kt`), is in
  `ZIP_AS_ROM_PLATFORMS` (`data/download/ZipExtractor.kt`), so `shouldExtractArchive` keeps the ZIP and
  `extractArchiveIfNeeded` (`GameLauncher.kt`) hands it over packed. Its default core is the built-in
  DOSBox Pure (`LibretroCoreRegistry.kt`, `dosbox_pure`; `EmulatorRegistry.kt`, `"dos" to "dosbox_pure"`).
  The slug is `dos`, as the plugin's.
- **Grout** (`a01f68c`): a one-file `.zip` is saved packed unless the owner turned on Unzip downloads
  (`download/extract.go`, `ui/download.go`). Its DOS folder is `DOS` on Anbernic, Koriki, Leaf, Onion and
  Spruce, `dos` on Batocera, Knulli and muOS, `pc` on ArkOS and ROCKNIX (`cfw/*/data/platforms.json`);
  their DOS core is DOSBox-Pure (Koriki, Leaf, muOS, Onion) or DOSBox (Spruce) (`save_directories.json`).
  Allium, MinUI, NextUI and TrimUI have no DOS folder, so Grout cannot place a DOS game there.
- **DOSBox Pure** (codeberg `schelling/dosbox-pure`, `9f82967`, README "Load Games from ZIP", "Mount Disk
  Images from Inside ZIP Files", "Auto Start", "Loading a dosbox.conf File"): it mounts a ZIP as `C:`
  and the first disk image inside as `A:` or `D:`. Its start menu lists the ZIP's executables; with one
  it runs it without the menu, and the player's choice is remembered. A `DOSBOX.CONF` inside is read
  only when its core option asks. No `.conf` and no named executable are needed.

40 game ZIPs sampled by archive.org's ZIP listing (seed 7): 36 hold their files at the root and 4 in
folders; 19 hold one program (EXE, COM or BAT), so DOSBox Pure starts the game, and 21 several, so
the player picks one in the start menu once (`Setup`, `Install` beside the game). 2 hold a disk image.

## Decision

1. **DOS's catalogue is the item's file list.** `dat-sources.json` gains the `archiveorg_files` source
   (`https://archive.org/download/<item>/<item>_files.xml`, format `files`) and `dos` pins the
   collection with `prefix: "Games/Files/"`. The DAT reader reads the list's `<file>` elements as
   records (`dat.ts`); `item-files.ts` keeps each ZIP under the prefix as a game of that one file. The
   game is named without the genre list and the image form (`Cabal (1988)(Capcom U.S.A., Inc.)`); the
   file keeps its own name, which is what a client saves. The platform's DAT authority is `archiveorg`.
2. **The game is the ZIP, served as it is.** Its catalogue SHA-1 is archive.org's, so the ZIP is the
   loose file the digest buckets hold (ADR-0032): `loosesOf` keeps a ZIP on a platform whose games are
   ZIPs (`zipGames`), and on no other. A play streams or fetches it and Ether checks the SHA-1. No
   other archive is listed in its place (`listed-copy.ts`), so Grout is never sent a folder set to
   unpack.
3. **Kinds and 1G1R read the name as TOSEC's.** `[b]`, `[h]`, `[o]`, `[f]`, `[tr]` and the rest are
   kinds as on every TOSEC platform; `[SW]`, `[FW]`, `[SWR]` and `[DC]` are not. With 1G1R on, an
   untagged release (English) beats a `(De)` one, a sound dump beats an `[a1]`, a game beats its
   `(Installer)`, and the newest version wins. The 189 images (`Games/Images/`) are left out: a
   CD game is installed from its image before it runs, and 90 of them share a title with a game ZIP.
4. **Metadata where it matches.** LaunchBox by title, as every platform, and again by the title before
   its first tag when the year agrees. Hasheous's DOS dump by title and year (one member of that title,
   whose signatures give that year), which brings its IGDB id, so IGDB's fields too. Box art by title from
   libretro's `DOS` thumbnails.
5. `INGEST_FORMAT` 39, for `dos` only.

## Consequences

- **7,595 games**: 7,038 plain, 46 fixes, 28 translations, 218 hacks, 143 bad dumps, 93 demos and 29
  overdumps. With the default kinds and 1G1R on, 5,211 are listed.
- **Metadata** (local build, 2026-12-18): 4,551 games carry some, 2,738 of the 5,211 listed by 1G1R.
  LaunchBox describes 3,041 (1,778 listed), Hasheous gives ids for 3,285, IGDB describes 2,222 (1,240
  listed).
- The build downloads one more Hasheous dump (291 MB) for DOS.
- A game with several programs shows DOSBox Pure's start menu once. An `(Installer)` release
  ranks behind its installed one, but where it is the only release it is listed, and it must be
  installed in DOSBox Pure first.
- A Grout user on Allium, MinUI, NextUI or TrimUI has no DOS folder; Grout decides that, not the plugin.
- Not yet seen launching on a device.
