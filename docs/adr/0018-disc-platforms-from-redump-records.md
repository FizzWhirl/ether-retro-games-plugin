# ADR-0018: Disc platforms take Redump's file records, not MAME's CHD hashes

- **Status:** Accepted
- **Date:** 2026-11-20
- **Related:** [sources.md](../sources.md), [ADR-0006](0006-verify-with-published-digest.md),
  [ADR-0012](0012-one-game-one-rom.md)

## Context

A play of one 3DO game could never be verified. The plugin found the right archive on archive.org, a
zip named as the game, and hashed both of its files, the `.bin` and the `.cue`. The catalogue expected
a hash that was neither.

That hash came from MAME's 3DO software list (`hash/3do.xml` at `mame0289`):

```xml
<disk name="example game (usa)" sha1="…"/>
```

A MAME `<disk>` is a CHD, and its SHA-1 is MAME's hash of the CHD's contents. No `.bin`, `.cue` or
`.iso` has that hash, and neither does a `.chd` file, whose own hash differs. The DAT reader
(`sources/dat.ts`) treated `<disk>` exactly like `<rom>`, so the CHD hash became the file's identity,
with no size and no extension.

Hasheous's 3DO dump carries the same game three ways: Redump's `.bin` and `.cue`, which match
archive.org's files exactly, and MAMERedump's `.chd` with size 0 and the hash MAME lists.

The problem was not one game. Nine platforms were pinned to MAME lists that describe their games as
disks: 3DO, PlayStation, Saturn, Dreamcast, CD-i, Sega CD, Neo Geo CD, PC-FX and PC Engine CD, about
8,700 `<disk>` entries at `mame0289`. Many PlayStation and Dreamcast entries carry Redump's hashes,
but only inside XML comments. MAME's 3DO list has 5 games.

## Decision

**Pin the nine disc platforms to their Hasheous dumps, and keep CHD hashes out of file identity.**

- `dat-sources.json` names each platform's Hasheous dump. The converter already picks one authority
  per game, No-Intro then Redump, TOSEC and MAMERedump, so a disc game gets Redump's file records.
- The converter drops MAMERedump `.chd` records (`isChdHash`, `sources/hasheous.ts`). Across the nine
  dumps all 26,086 MAMERedump records are `.chd` with size 0.
- The DAT reader leaves out `<disk>` elements. None of the 37 MAME lists still pinned has one, so
  this only affects a DAT an operator supplies.
- An imported platform whose pin now names another source is re-imported at once
  (`reimportWork`, from the source URL its metadata records), not at the next daily check.

**Three converter faults showed up on these dumps, fixed with it** (`sources/hasheous.ts`;
`INGEST_FORMAT` 2, so every Hasheous platform re-imports):

- **Duplicates were removed across sources before a game's source was chosen.** A dump often lists a
  file twice, from ScreenScraper and from Redump. The ScreenScraper copy came first and was kept, then
  dropped as untrusted, and the file vanished: that 3DO game's retail disc was missing. They
  are now removed within the chosen source.
- **A `.bin` and its `.cue` counted as two versions of one game**, so each file became a game. A
  version is now a file stem. The same name twice is another version only when the whole stem repeats
  (two `Tetris.gb`, or two complete pairs); a lone repeat, such as a disc Redump lists with two `.cue`
  sheets, keeps its first copy.
- **A game made only of cue sheets** (`.cue`, `.gdi`, `.ccd`) holds none of the disc and is left out.

Games before and after, counted by running the converter over each dump on 2026-11-20:

| Platform | MAME games | Hasheous games |
| --- | ---: | ---: |
| 3DO | 5 | 823 |
| PlayStation | 2,915 | 10,233 |
| Saturn | 2,244 | 1,953 |
| Dreamcast | 989 | 1,685 |
| CD-i | 646 | 2,341 |
| Sega CD | 504 | 540 |
| Neo Geo CD | 110 | 193 |
| PC-FX | 15 | 57 |
| PC Engine CD | 507 | 522 |

Most disc games are a `.bin` and a `.cue` (8,158 on PlayStation), or an `.img` with its `.ccd` and
`.sub`. A few dozen per platform are single files, mostly BIOS images. PlayStation's count includes
about 1,700 PSN `.pkg` and `.rap` entries from No-Intro, which archive.org's disc sets do not hold.
(Since removed; see the note below.)

## Consequences

- **Disc games can be verified.** Their catalogue hashes are hashes of files archive.org serves.
- **The catalogue changes on these platforms.** Most grow, Saturn shrinks a little. Games whose only
  record was a CHD hash (about 990 dump entries) are no longer listed. They could never be verified,
  and listing them promised a game that verification would refuse.
- **Every Hasheous platform re-imports once**, because the converter fixes change what is stored
  (`INGEST_FORMAT` 2). Maintenance does one per slice, after first imports.
- **Ids on these platforms change, and some move to another game.** A RomM id is a hash of platform
  and title with a suffix on collision, and regional releases of one game collide, so which release
  gets which id depends on what the import holds. Measured live: the USA release of
  that 3DO game has a new id, and the id it had under MAME now names the Japan release. A
  save stored against an old id would attach to whichever game holds it now. The plugin is
  unreleased, so no install has such saves; the id scheme itself is unchanged here.

  *Later:* the id scheme was then changed so this cannot recur (`INGEST_FORMAT` 3). An id now
  hashes the full title, region and revision included, and a collision is settled by the games'
  file digests rather than by DAT order, so regional releases no longer share a base and cannot
  trade ids whatever order an import holds them in. Ids still differ from the MAME-era ones where
  the source spells a title differently, which is a different game name, not a swap. No migration
  of saves was written: the plugin was unreleased, so none existed.
- **Hasheous carries the risks recorded in `dat-sources.json`**: no version tag, so freshness follows
  the ingested hash, and its terms for bulk reuse are unconfirmed. 25 platforms already depended on
  it.
- **A CHD collection on archive.org still cannot verify these games**, because a `.chd` file's hash
  is neither Redump's nor MAME's. Checking a CHD would need the hash stored in its header, which is a
  claim rather than a computed digest. Not done.

## Note: store downloads left out on disc platforms (2026-11-20)

Amended 2026-12-15 by [ADR-0090](0090-psn-games-on-playstation-3.md): PlayStation 3 lists the PSN games NoPayStation serves.


The PlayStation dump files No-Intro's PSN sets under the console, and No-Intro outranks Redump, so
962 dump games took a `.pkg` (most with a `.rap` licence) as their identity. 694 of them also carried
Redump's `.bin` and `.cue`, which were discarded: the PSN entry replaced the disc. The converter now
drops `.pkg`, `.rap`, `.edat` and `.pbp` records on `media: "optical"` platforms **before** choosing
each game's source (`ConvertOptions.disc`, `sources/hasheous.ts`; `INGEST_FORMAT` 3). The order of
sources is unchanged, so No-Intro's Dreamcast dev-kit images and Sega CD BIOS images still win where
they are the only or best evidence.

Measured by running the converter over the nine dumps, games after grouping:

| Platform | Before | After | Change |
| --- | ---: | ---: | --- |
| PlayStation | 10,233 | 9,654 | 1,983 package entries out; 1,381 Redump discs back in |
| PC Engine CD | 522 | 522 | one PSN package replaced by its Redump disc |
| Neo Geo CD | 193 | 193 | one game of PSP `.edat` files replaced by its TOSEC disc |
| the other six | | | unchanged |

No game that had a non-package file before is missing after: every file of every such game is still
in the catalogue.

The recorded header now names the sources the games came from, with counts, rather than the best
source present anywhere in the dump. 3DO read `Hasheous - NoIntros`; it now reads
`Hasheous - Redump 692, TOSEC 129, NoIntros 2`. The two No-Intro entries are Nintendo DS ROMs that
Hasheous filed under `PO'ed`, which No-Intro's rank still lets displace TOSEC's disc; not fixed here.


## Note: title downloads left out on disc platforms (2026-11-20)

The Wii U dump made 245,820 records into 2,607 games, about 94 a game. No-Intro's Wii U sets are
NUS downloads, a folder per title of numbered contents (`00000000`, the `.app` dropped), `.h3` hash
trees, a `tmd.N` per version and a `cetk` ticket, and Hasheous files every version, update and DLC of
a title under the game's name. No-Intro outranks Redump, so 2,380 games took such a folder as their
identity and only 227 Redump's disc image. They could not be played as served: the same `00000000`
appeared several times in one game, a set keeps the first copy of a name, and no emulator loads
contents stripped of their names. Wii's dump is the same with WiiWare and Virtual Console titles,
plus `titleKey.bin` and `titlePass.txt`.

The converter now treats these as downloads, like the PSN files above (`isTitleContent`,
`sources/hasheous.ts`; `INGEST_FORMAT` 5): on `media: "optical"` platforms a record whose own file
name is a NUS content, `tmd`, `cetk`, `title.tmd`/`.tik`/`.cert`, `titleKey.bin` or `titlePass.txt`
is dropped before each game's source is chosen. Across the sixteen disc dumps the names match only
No-Intro's Wii U and Wii sets, eight untrusted ScreenScraper `title.tmd`, and one Wii U title
(Dragon Quest X, 9,042 contents) Hasheous filed under PS3's Army of Two and a PSP LittleBigPlanet
DLC. On PS3 it had displaced Army of Two's three Redump discs, which come back.

Games after grouping, from the converter over the dumps:

| Platform | Before | After | Change |
| --- | ---: | ---: | --- |
| Wii U | 2,607 | 481 | 154 games now take their Redump disc; 2,217 download-only titles out |
| Wii | 5,538 | 4,007 | 30 games now take their disc; 1,572 download-only titles out |
| PS3 | 4,592 | 4,594 | Army of Two's Redump discs back in place of the misfiled contents |
| PSP | 5,087 | 5,086 | the misfiled contents out of a DLC entry, which had nothing else left |
| the other twelve | | | unchanged |

No file that is not a store or title download is missing after: every such file of every game is
still in the catalogue. **What leaves is every eShop, WiiWare and Virtual Console title that exists
only as a download** (EarthBound, Tengami, Severed, WiiWare games): real games, but entries that could
not be played, and the disc sets the plugin verifies against do not hold them. Listing them would need
a source that serves them whole (`.wua`, `.wad`) and a digital platform to hold them; not done here.

Measured with the offline import harness (the real modules in QuickJS, a 384 MiB QuickJS memory
limit, 2,000-member read slices; times in seconds, the final step being the unsplittable pile read,
convert, group, ids, pack and write):

| Platform | Records | Games | Import | Final step | Index write |
| --- | ---: | ---: | ---: | ---: | ---: |
| Wii U before | 245,820 | 2,604 | 21.1 | 11.4 | 4.0 |
| Wii U after | 650 | 478 | 11.8 | 2.3 | 0.02 |
| Wii before | 85,629 | 5,538 | 7.8 | 4.2 | 1.6 |
| Wii after | 20,555 | 4,007 | 5.5 | 1.8 | 0.5 |

The heap's high-water mark is unchanged (Wii U 474 MiB, Wii 420 MiB; 309 and 286 MiB with 200-member
slices): it is reached while members are read and parsed, before conversion. At Ether v0.3.16 the
declared `memoryBytes` bounds neither the JS heap nor the wasm memory
([contract](../upstream/contract.md), Runtime), and the harness, which does enforce 384 MiB on
QuickJS's own allocations, completes both imports, so no read-slice cap is added.

## Addendum, 2026-11-28: a track belongs to its disc

A Hasheous game often holds several releases of a disc: the retail pressing, a demo, a beta. They
are told apart by file stem, but a `(Track n)` marker made every file of a multi-track disc read as
"a piece", so such a game stayed one set of every release's tracks. One PlayStation
game was 81 files of three releases; it could not be served, and its preparation held the
download lease while other games waited. The track marker now comes off before stems are compared
(`trackFree`, `sources/hasheous.ts`), so each release is its own game and discs of one game still
join. On the published catalogue 1,059 games across twelve platforms held more than one release's
sheet (PlayStation 458, Saturn 293, Dreamcast 91, Sega CD 64). Import format 15 re-imports those
twelve.
