# Sources and the catalogue

*Reference. Describes the code on `main` as of 2026-11-19. The model is recorded in
[ADR-0014](adr/0014-indexers-and-providers.md); update this page with any change to it.*

## Two questions, kept apart

1. **Which games exist?** Answered by trusted checksum lists — DATs — which name every game and the
   SHA-1/CRC32 of its files. This is the catalogue, and it never depends on whether a file can be
   found.
2. **Where are the bytes, and are they the right ones?** Answered by sources at play time, and
   settled by comparing what arrives with the DAT's checksum, or, for a set r-Roms names, by a
   confident name match ([ADR-0049](adr/0049-trust-r-roms-sets-by-name.md)).

## The catalogue: DATs and platforms

`sources/platforms.ts` lists **97 platforms**: name, slug, file extensions, DAT authority, media
class, BIOS requirement, and the names other databases use for it.

**IGDB's platform taxonomy** (category, generation, family) is recorded once per IGDB platform id
beside the table, and the RomM platform replies answer it as `category`, `generation`, `family_name`
and `family_slug`; Grout's platform-mapping filters read them. IGDB's API needs a Twitch key, so the
values are copied from RomM 5.4.1's `IGDB_PLATFORM_LIST` (`backend/adapters/services/igdb.py`), a
keyless mirror of IGDB's `platforms` endpoint keyed by the same id, which is also exactly what a RomM
server answers. 83 platforms have values (77 IGDB ids); the 14 with no IGDB platform answer them empty
(`""`, generation `null`), and `generation` is -1 where IGDB records none, as in RomM. Copying them
corrected four ids the table held: the X1 (77, not PC-8800's 125), the PC Engine CD (150, not the
SuperGrafx's 128), ScummVM (none: 34 is Android), and filled six it lacked (64DD, Macintosh, Mega
Duck, Pokemon Mini, Sega Pico, Xbox).

`sources/pinned.ts` (generated
from `dat-sources.json` by `scripts/emit_pinned.py`) pins a source for each:

| Source | Platforms | Format |
| --- | --- | --- |
| Hasheous platform dumps | 58 | ZIP of one JSON document per game, each carrying signatures from several authorities |
| MAME software lists (`mamedev/mame`, tag `mame0289`) | 8 | XML, one `<software>` per game |
| libretro-database (`v1.22.1`): No-Intro's own DATs and libretro's | 13 | clrmamepro text |
| archive.org's file list of one item (`<item>_files.xml`) | 2 (DOS: the Total DOS Collection; arcade: FinalBurn Neo's full non-merged set) | XML, one `<file>` per file with archive.org's size, CRC-32, MD5 and SHA-1; each ZIP under the pinned folder is a game of that one file ([ADR-0096](adr/0096-dos-from-the-total-dos-collection.md)); arcade's ZIPs are named by FinalBurn Neo's DAT (`titles`, pinned to a commit of `libretro/FBNeo`), BIOS sets left out ([ADR-0099](adr/0099-arcade-from-finalburn-neo.md)) |
| none | 15 | another name for a listed platform (`alias` in `dat-sources.json`), or no game list exists; there is no way to supply one |

A platform with an enabled row in `sources/enroms.ts` also reads archive.org's En-ROMs DAT for it (a ZIP holding
one `.dat`, pinned by its dated name), named as the `enroms` authority and ranked last; only its files
the platform plays are listed, all of them fan translations. archive.org serves En-ROMs only to an
archive.org account, so without one the platform is built without it
([ADR-0091](adr/0091-en-roms-fan-translations.md)). 24 platforms read 29 DATs (#57): every platform
with a catalogue whose En-ROMs games are in a collection ZIP. Disc platforms wait for #44; the table
names every DAT left out and why.

The catalogue build also lists **RetroAchievements' hacks and translations** on SNES, GBA, Mega Drive,
Game Boy, Game Boy Color, Master System and Game Gear (`sources/rapatches.ts`,
[ADR-0101](adr/0101-retroachievements-patches-applied-at-play.md)): each BPS or UPS patch RetroAchievements
links to a hash, whose footer names a base the platform holds, is a game of the `hack` or `translation`
kind, its file the footer's CRC-32 and size. No source holds such a file: a play's job fetches the base,
applies the patch from RAPatches and checks the result's CRC-32.

It lists **Romhacking.net's hacks and translations** the same way (`sources/romhacking.ts`,
[ADR-0105](adr/0105-romhacking-net-patches-made-by-a-scan.md)), from archive.org's frozen item of the site
(`romhacking.net-20240801`, behind an archive.org login): a scan (`scripts/romhacking-scan.ts`, kept as
the `romhacking-scan` release) ties each database row to a file of the catalogue (a game's of any kind)
by the base checksum its `rominfo` names (or another source's SHA-1 of the same file, or an NES ROM's
headerless one), reads only its patch archive out of the 12.6 GB ZIP by range, applies the IPS, BPS,
UPS, xdelta or PPF patch to that base (with a copier header, N64's byte order or an NES file's iNES
header taken off where `patchhints` and the checksums say) and keeps the result's CRC-32, SHA-1 and
size; an archive of variants makes a game of each. Only those results are listed. A play's job
fetches the base, reads the patch archive by range with the install's archive.org account, and serves
the result only when Ether's CRC-32 and SHA-1 of it are the scan's.

Every reader tells each record's kind before games are formed (`sources/release-kinds.ts`): bad dump,
overdump, hack, pirate copy, crack, trainer, modified copy, BIOS file, program, demo, fix or fan
translation, by name tag and, in a Hasheous dump, by the flags and categories its records carry. BIOS
files and programs are never listed. The owner chooses in Settings ("What the catalogue lists") which of
the rest are; by default fixes and translations are, the others are not. Every kind is imported, each
game marked with its kind, and the choice acts when the catalogue is published, so a change republishes
and imports nothing (ADR-0076). A TOSEC record with no category is taken for a game, except on the
Commodore 64, where the catalogue build judges it by the rest of the dump
([ADR-0125](adr/0125-a-computers-dump-is-judged-for-what-is-not-a-game.md)). On a home computer, one title by two
publishers is two games ([ADR-0126](adr/0126-a-computers-releases-are-told-apart-by-publisher.md)). Which providers are combined
per platform, and why, is the [DAT sources study](audits/2026-12-09-dat-sources.md).

**Disc platforms come from Hasheous, not MAME** ([ADR-0018](adr/0018-disc-platforms-from-redump-records.md)).
A MAME `<disk>` is a CHD, and its SHA-1 is MAME's hash of the CHD's contents, which no `.bin`, `.cue`,
`.iso` or `.chd` file has. So the reader leaves `<disk>` out, the Hasheous converter drops MAMERedump
`.chd` records, and the nine disc platforms MAME used to supply (3DO, PlayStation, Saturn, Dreamcast,
CD-i, Sega CD, Neo Geo CD, PC-FX, PC Engine CD) take Redump's file records from their Hasheous dumps.
On those platforms (`media: "optical"`) the converter also leaves out store downloads (`.pkg`,
`.rap`, `.edat`, `.pbp`) before choosing each game's authority, so a PlayStation game that No-Intro
lists as a PSN package and Redump lists as a disc gets the disc, and a game that is only a package is
not listed: archive.org's disc sets do not hold them. A console's **title downloads** are left out
the same way (`isTitleContent`): No-Intro's Wii and Wii U NUS sets, a title's numbered contents
(`00000000`, `00000001.app`), Wii U hash trees (`.h3`), metadata (`tmd.N`, `title.tmd`), tickets
(`cetk`, `title.tik`) and the key files a downloader writes (`titleKey.bin`, `titlePass.txt`).
Hasheous files every version, update and DLC of a title under the game's name, so a Wii U game was
about 94 such files outranking Redump's disc image, and served as a set it was no title's contents.
Wii U and Wii now list their discs; an eShop, WiiWare or Virtual Console title that only exists as
a download is not listed ([ADR-0018](adr/0018-disc-platforms-from-redump-records.md), note of
2026-11-20). The platform's recorded header names the
authorities its games came from, with counts (`Hasheous - Redump 692, TOSEC 129, NoIntros 2`), not
the best authority present somewhere in the dump.

**Reading a dump** ([ADR-0021](adr/0021-dump-read-and-convert-formats.md)). A Hasheous member is
~40 KiB of indented JSON whose ROM lists are about a fifth of it. `signaturesInMember`
(`sources/hasheous.ts`) finds the `Attributes` list and each attribute's `Value` list in the member's
bytes (the layout puts one key per line, so a `[` preceded by `\n  "Attributes": ` or
`\n      "Value": ` is one) and decodes and parses only those lists and the game's name; a member
laid out any other way is parsed whole. Over the 133,008 members of the 34 pinned dumps the two give
identical signatures. What a read extracts is versioned by `DUMP_READ_FORMAT`
(`sources/dump-pile.ts`), separately from what an import builds from it (`INGEST_FORMAT`): the
signatures read are kept in the blob cache after the import, and an import of a dump whose bytes are
unchanged (the same `blob:<sha256>`) converts that pile rather than reading the members again. Bump
`DUMP_READ_FORMAT` when what is extracted changes; bump `INGEST_FORMAT` when grouping, ids or packing
do.

**Members Ether flags by name** ([contract](upstream/contract.md), "Member names, and reading flagged
members by index"). Hasheous names some documents `<set>\<title> (<id>).json` — 991 games over the
pinned dumps, 22% of Dreamcast, and also Saturn, PlayStation, Sega CD, CD-i, Neo Geo CD, Amiga and
Macintosh. `archive.list` flags such a member `unsafe`, and Ether opens it by index all the same
([#632](https://github.com/braedonsaunders/ether/issues/632)), so it is read in the batch like any
other. A further 152 members across 14 dumps (all of Amstrad CPC's 54 losses) had a colon in the name,
which Ether allows but the plugin's copy of its rule once refused; `archiveNameRefusal`
(`sources/blob.ts`) is now Ether's rule exactly. A member that still cannot be read (not valid JSON,
or the host failed to return it) is counted in the platform's status as `unreadable`.

**Grouping** (`sources/ingest.ts` `groupGames`, `sources/titles.ts`): records become games by name
with the disc qualifier removed, so `Game (Disc 1)` and `(Disc 2)` are one game with two parts, in
disc order. In a Hasheous dump one authority is chosen per game (No-Intro, then Redump, TOSEC, MAME
Redump). Two records sharing a name are *alternate versions* only when every file name extends the
game's name and none marks a disc, side or track: each becomes its own game, named after its own file
where that is unique (`Spider-Man (Europe) (Rev 1)`) and otherwise kept apart by a hash tail.
Otherwise the files are read as **releases** (`releaseStem`, `INGEST_FORMAT` 36): a file's release is
its stem without the tag that marks a piece (`(Disk 2 of 3)`, `(Disc 1)`, `(Side B)`, `(Data Disk)`)
and the labels after it. Two releases or more are each a game of their own pieces when they name one
title before their tags (Amiga's `Fatman (Europe) (AGA)` and `(ECS)`, three disks each; a C64 program's
cracks; Xbox's `Gunvalkyrie`, three regions under a name none carries), and on a disc platform also
when the titles differ but each is named in full, since Redump marks every piece and Hasheous joins
unrelated discs. A split release whose name another Hasheous game also gives takes a hash tail. Files
named by no shared title (PC-98's `mrcry2sy.d88`, `mrcry2da.d88`) stay one game. Off the disc
platforms one program in several forms (`.d64`, `.t64`, `.prg` of one stem) keeps only the form the
platform's extensions rank first. Last, whatever list its files came from, no two files of a game share
a name (`distinctFiles`, `INGEST_FORMAT` 45), since a ZIP unpacks only one of them. Discs whose sheets name
the same tracks (two Dreamcast dumps, each a `.gdi` with its `track01.bin`) are a game each, with their own names.

**Ids** (`sources/ids.ts`): a game's RomM id is a 31-bit hash of platform and the game's full title,
region and revision included (`Captain Quazar (USA)` and `Captain Quazar (Japan)` hash apart).
Where two games still share a base — alternate dumps of one title, or a chance collision — the one
that sorts first by title and file digest keeps it and the other takes a suffix seeded by its own
digest, so an id never depends on the order an import read its games in. Ids are unique across all
platforms, and one that does not collide never changes, so a client's remembered ids and the saves
keyed by them survive a re-import. The scheme changed at `INGEST_FORMAT` 3 (before it, regional
releases shared a base and the first listed took it); the plugin was unreleased, so no saves were
migrated.

**What an import costs in the guest.** Everything after a source is read runs in the guest, where
every JavaScript operation costs microseconds and a `slice` is a copy. Measured with the QuickJS
bench (wasm under Node, about 30× faster than Ether's wazero guest, so compare ratios; ADR-0020), on
real Hasheous dumps and MAME softlists, milliseconds:

| Stage | 3DS (75,696 records, 9,389 games) | PS3 (14,024 / 4,592) | Amiga (97,443 / 58,761) | NES softlist (5,578 / 3,108) |
| --- | --- | --- | --- | --- |
| read the source (XML parse; dumps: re-parse stored signatures) | 362 → 345 | 681 → 696 | 738 → 705 | **65,602 → 791** |
| convert signatures to records (`convertDump`) | 1,825 → 823 | 736 → 338 | 3,413 → 1,768 | — |
| group into games (`groupGames`) | 883 → 232 | 213 → 130 | 1,641 → 925 | 94 → 58 |
| ids (`assignIds`) | 548 → 240 | 207 → 98 | 2,608 → 1,135 | 117 → 55 |
| hash tables (`packRecords`) | 1,188 → 791 | 205 → 132 | 1,580 → 1,051 | 58 → 37 |
| write to KV (`writePlatform`, mostly `packGames`) | 5,639 → 1,495 | 989 → 345 | 8,531 → 2,973 | 419 → 144 |
| publish items (`Publisher.publish`) | 6,868 → 2,189 | 1,325 → 474 | 9,634 → 3,857 | 583 → 228 |

So a 3DS import's conversion-to-KV, which held the long-work lease about five minutes live, is now
about two, and its publish about one. The stored index and the published items are byte-for-byte
what they were: records, games, ids, both hash tables, every KV value and every item payload were
compared on all of the platforms above (and 3DO, SNES and Mega Drive), and `test/same-output.test.ts`
holds each rewritten function to its previous version (`test/reference/before-speed.ts`). The bench
shim times KV writes and `kinds.upsert` as free, so a live import also pays its host calls on top.

Where the time went, and the rule each fix follows:

- **No copies of what is left.** The XML scanner handed each tag on as `buffer.slice(tag)` — the rest
  of a 1 MiB chunk, copied per tag — which made a softlist quadratic (`nes.xml`: a minute on the
  bench, half an hour in the guest). It now works by offset (`sources/reader.ts`).
- **Ask per name, not per record.** A dump's game has one name across all its files (eight on 3DS),
  so `disambiguate` checks a name's region and disc qualifiers once; `partOrder` returns the given
  order when every name is equal; `groupGames` reuses the last record's key.
- **Words, not bytes.** SHA-1 and CRC32 hex become bytes eight digits (one `setUint32`) at a time;
  game ids use a table CRC; base64 encodes 12 bits a lookup.
- **One host call, not one per string.** Ether's `TextEncoder` and `TextDecoder` are JavaScript
  wrappers around Go functions (`internal/plugins/wasm/js.go`), and the decoder's constructor runs a
  regex. A game shard's texts are encoded together, an ASCII text is sliced out of the shard rather
  than decoded, the codec instances are kept, and a byte length is the character length when the
  text is ASCII (`utf8Length`).
- **Sizes without bytes.** A published multi-file item needs its ZIP's segment sizes, not its
  headers, so `setLayoutSizes` works them out arithmetically; the resolver still builds the bytes.

Conversion is still one unsplittable step: `msPerMember × members` remains its (now generous)
estimate, and it is not resumable. Making it resumable or reporting progress from inside it would
change the read/convert split in `ingest.ts`; at these costs a 2-hour job call has ample room.

**One version per game (1G1R)** (`intake/one-game-one-rom.ts`), off by default: at publish, keep one release per
game, chosen by the operator's preferred languages, then region order (every region, USA, Europe, World, UK, Australia, Canada, Japan first by default), then
the DAT's own parent/clone relation and retool's curated clone lists. Hidden releases stay in the
index and resolvable; turning it off restores them on the next publish.

**Metadata**, all bulk downloads rather than per-request APIs ([ADR-0011](adr/0011-bulk-metadata-sources.md)):

| What | From | Keyed by |
| --- | --- | --- |
| Descriptions, genre, developer, release date | LaunchBox `Metadata.zip` (one ~110 MB download) | Platform and title |
| Release year and genre | OpenVGDB's SQLite release, read by the catalogue build (ADR-0081) | ROM CRC |
| Series (Argosy's "Browse by Series") | libretro's franchise lists, read by the catalogue build (ADR-0081) | ROM CRC |
| Box art | The libretro-thumbnails repositories on GitHub: one API listing per platform, images by raw URL ([ADR-0029](adr/0029-box-art-from-github.md)) | Platform and title |
| BIOS files | RomM's BIOS manifest, served from the retrobios pack | File name and checksum |

## Sources: indexers, expanders, providers

| Source | Finds sets | Lists a set's files | Delivers bytes | Verified? | Default |
| --- | --- | --- | --- | --- | --- |
| **Internet Archive** | Search for the platform's No-Intro/Redump collections; for C64, Amstrad CPC and Amiga, the Software Library's items, read in the catalogue build | Item metadata, with published digests | HTTP download, or a member streamed from a ZIP | Yes | On |
| **r-Roms megathread** | A community index of known-good sets, naming Internet Archive items and Minerva sets | — | — | — | On |
| **NoPayStation** | Its PS3 games catalogue, by package file name (ADR-0090) | — | HTTP download of the package from Sony; the licence written from its key | Yes | On |
| **En-ROMs** | — (its DAT names the files, ADR-0091) | — | The per-game ZIP inside the platform's collection ZIP, downloaded with the archive.org account; the member checked | Yes | With Internet Archive |
| **RAPatches** | — (the build's `<slug>.rapatches.json` names each patched file, ADR-0101) | — | The base fetched as any file, patched in the job with RetroAchievements' patch from GitHub | Yes, by the patch's CRC-32 and size | With the hack and translation kinds |
| **Romhacking.net** | — (the build's `<slug>.romhacking.json` names each patched file, ADR-0105) | — | The base fetched as any file, patched in the job with the patch read by range from archive.org's Romhacking.net ZIP, with the archive.org account | Yes, by the scan's CRC-32 and SHA-1 | With the hack and translation kinds |
| **Minerva** | — (its sets come from the r-Roms index) | Its listing: one torrent per set | Ether's debrid streams a member of the torrent | By Ether against a DAT digest, else trusted by name | On |
| **Your indexers** | Ether's Usenet and torrent indexers, searched by title in the platform's category | `usenet_check`, `release_files` | Usenet provider, or the debrid when it already holds the torrent | By Ether against the catalogue's digest | On |

The role types are in `providers/roles.ts`; which sources load is the operator's toggles, read by
`providers/registry.ts`.

### Internet Archive

The set index (`providers/collections.ts`) is built per platform, in a job: a search for the
platform's collections (up to 100 rows), plus the sets the r-Roms index names, then each set's file
list. It records which archive holds which game, so playback is one KV read. File lists are cached in
the blob store (`providers/files-cache.ts`). An account in settings signs the plugin's own requests
(IA-S3 keys and login cookies from archive.org's login), so a file it downloads to check can come from
an item limited to signed-in users, and a `range` or container URL on archive.org that Ether streams
itself carries the same login in its `headers` for five minutes
([ADR-0031](adr/0031-sign-sources-ether-streams.md)). Each set's `/metadata` read also records whether
the item is restricted (`archive:restricted:v1`), so `http.hash`, which sends no login, is not asked
about one, and with no account a restricted game says it needs one
([operating.md](operating.md#settings)).

For C64, Amstrad CPC and Amiga the index also holds the Software Library's items, archive.org's
collections of one game per item ([ADR-0077](adr/0077-the-software-library-as-copies.md)). Reading
them is a `/metadata` call an item, 102,322 for C64, so the catalogue workflow reads them
(`scripts/software-library-scan.ts`) and publishes the files whose SHA-1 the catalogue holds as
`<slug>.library.json`; the set index build downloads that file and files each copy in the digest
buckets under its own item. A dated set's copy of the same file is preferred.

### r-Roms megathread

`sources/rroms.ts` reads the 32 pages of [r-Roms](https://github.com/r-Roms/r-Roms.github.io) that
carry sets, in a job, and stores an index of `platform → set` in the blob cache, rebuilt weekly. A page
that fails to load keeps its previous entries; a lookup never touches the network. The rules are the
measured ones of the generator it replaced: HTML entities and percent escapes decoded, mixed pages
attributed by name with a hand-checked alias table, megathread paths known to 404 renamed, Minerva's
Internet Archive mirrors kept as the folder the link names (`Internet Archive/<uploader>/<item>/…`; refused until 2026-12-18, when they listed nothing; one that still lists only the item's own files is refused when read), Xbox 360 never filed under Xbox. One
Internet Archive item that holds several systems is listed under each platform that names it.
For r-Roms the code carries only which page covers which console, not the links on it.

### Minerva

Minerva lists its sets as torrents. A match becomes a `release` source naming the torrent and the
file inside it; Ether's debrid streams it, so the plugin never holds the bytes and cannot check them.
Releases the operator's debrid already holds are offered first. Since Ether v0.3.15 a release that
names its file may select a non-video one, so a Minerva answer plays a ROM
([ether#574](https://github.com/braedonsaunders/ether/issues/574)). It has no sets when the r-Roms
source is off, and says so.

Every Minerva set comes from r-Roms, so every Minerva file is trusted
([ADR-0049](adr/0049-trust-r-roms-sets-by-name.md)). A file whose set's DAT entry has the catalogue's
checksum is offered with that checksum declared, for Ether to check. Otherwise a file whose name is a
confident match (below) is offered at once without one: the file inside its archive, except on a disc
platform, where an archive would be served whole and a loose file may be another format (an RVZ for an
ISO), neither being the file the RomM listing names; those are not offered, and the reason says so
([ADR-0070](adr/0070-the-listing-names-the-quicker-copy.md), #5). Sets no DAT covers, such as
GameCube's and Wii's RVZ sets, are matched by name.

**A disc platform's set with no DAT is indexed at its torrent's exact sizes**
([ADR-0071](adr/0071-the-debrids-copy-of-the-listed-archive.md)). Minerva publishes each set's
`.torrent` under `/assets/` on its own host, named by any of the set's file pages (`/rom?id=N`), not by
the listing. A job reads it once per infohash (its file list only, from the front; the piece hashes
are never read) and keeps each file's length (`minerva-torrent:v2:`, by infohash and set: an Internet Archive mirror's torrent is its uploader's, shared by its items). With those sizes, the one-file
decision (the listed copy, `intake/listed-copy.ts`) can name a Minerva archive in the RomM listing:

- a game whose trusted archive is on archive.org stays listed as that archive; when Minerva holds a
  file of that exact name and size and the debrid holds it, its download is the debrid's copy first,
  with archive.org's fetched by the job only if that does not open (a failed open is remembered for
  six hours, `sources/debrid-offers.ts`);
- a game with no copy on archive.org is listed as Minerva's archive confidently the game, at the
  torrent's size, and served by the debrid alone, or refused with the reason.

Minerva's host answers a request made right after another 429 with `Retry-After: 1` (measured
2026-12-01: the file page after the set's listing); the torrent step waits that out, at most twice.

**Names, mirrors and file pages** (measured 2026-12-18). A listing's `data-name` is lower-cased for its
search box; the link's text is the torrent's own spelling, which Ether's debrid selects a file by, so
that is the name kept. An `Internet Archive/<uploader>/<item>/` mirror's torrent is the uploader's (all
of that uploader's items in one), so its file is selected by its path, not a base name another item may
share. Each file's page (`/rom?id=N`) names that file's exact size and SHA-1 (of the file Minerva
holds, so of a zip, not its ROM); no listing or JSON endpoint gives them in bulk. A play reads at most
two pages: a loose file whose SHA-1 is the catalogue's is served on that checksum whatever it is
called (the GameCube ISO mirrors are Redump's dumps, often named without a region), and a file served
whole by the debrid declares Minerva's SHA-1 of it, so Ether refuses a truncated or substituted file.

**Page SHA-1s read in the catalogue build** ([ADR-0095](adr/0095-minerva-page-sha1s-read-in-the-catalogue-build.md)).
For the sets `MINERVA_PAGE_SETS` names (Ghostware's European and Asian GameCube ISOs, the only r-Roms
Minerva sets whose loose files are the catalogue's dumps) the build reads every page once
(`scripts/minerva-page-scan.ts`, only new or changed rows after that, or a mirrored archive.org item's
SHA-1s in one call where the item still answers) and publishes `<slug>.minerva.json`, the files whose
SHA-1 the catalogue holds. An install folds them into its Minerva index, so a play serves such a file on
its checksum whatever it is called, with no page read, and 1G1R counts the game as held. Every No-Intro
and Redump set on Minerva is one ZIP a game, whose page SHA-1 is the ZIP's, and its DAT already names the
ROM; Wii's WBFS, every RVZ, NKit, CHD and WUA can never be Redump's file.

**Wii U is listed as a WUA** (owner's decision 2026-12-18): a USA game the r-Roms WUA sets hold under a
confident name (`confidentLoose`: the WUA's `(DLC)` and update `(v48)` and the disc's revision are not
compared, the title by its key) is listed as that `.wua` at its torrent's exact size and served whole
by the debrid (`LOOSE_WHOLE`), before any other copy (`LOOSE_FIRST`). No DAT covers a WUA, which
bundles the update and DLC.

**A Wii game archive.org holds no archive of may be listed as a WBFS** (2026-12-18): the three
USA sets r-Roms links hold 1,255 `.wbfs`, named by title and disc ID (`Okami [ROWE08].wbfs`).
The region is the disc ID's (`wiiRegion`: `E` USA, `P` Europe, `J` Japan, `K` Korea; other codes are
not matched), the title is compared by its key, and the file must be at least 1 MiB. Argosy 3.8.0's
Wii platform takes `.wbfs` and hands it to Dolphin. Only a game with no archive.org archive at all is
listed so: the sets sit in one 5.3 TB uploader torrent (3,979 files) that no debrid plan holds whole.

### Your indexers

`providers/indexers.ts` searches the Usenet and torrent indexers set up in Ether, on every platform
([ADR-0047](adr/0047-every-indexer-on-every-platform.md)), always with a category (Ether's Cardigann
runs a search without one as a film search). A release is offered only when it holds the catalogue's
exact file: a Usenet release complete on the provider (`usenet_check`), a torrent the debrid already
holds (`release_files`, with `cachedOnly`), or, when the owner allows uncached downloads (Ether's debrid
policy, [ADR-0051](adr/0051-adopt-ether-v0.3.23.md)), a seeded torrent whose `.torrent` lists the file,
offered after every ready copy for the debrid to fetch. The settings choose which indexers
([operating.md](operating.md#settings)). A search runs only when no copy is ready; a job's outcome is
kept for six hours (`indexers:v2:<sha1>`), and each release's check and listing too, shared by every
file of a game (`indexers:v1:fact:`).

## How a file is proved

`sources/verify.ts`, shared by every source:

- **A published digest that matches** the DAT's SHA-1 is proof without downloading anything. The
  job remembers such a file (`remote:v3:`), and a set's loose files are indexed by their published
  SHA-1 ([ADR-0032](adr/0032-stream-what-a-published-digest-proves.md)). A file so proved is
  downloaded by the job at any size up to the owner's download limit (`fetchedByJob`), because the
  clients wait for the whole file and the job's download beat Ether's range stream at every size
  measured ([ADR-0067](adr/0067-the-fastest-first-download.md)); a play streams it from archive.org by
  range only when it is over that limit or the job could not download it. An archive member of at most
  8 MiB is streamed with the DAT's digests declared,
  for Ether to check, instead of the archive being downloaded (Ether reads it whole inside a 30 s
  open). A job downloads one file or archive up to the owner's download limit, 8 GiB by default
  (`ownerLimits`, [ADR-0065](adr/0065-the-download-limit-is-the-owners.md)), and asks `http.hash` for
  nothing over `ONE_HASH_BYTES`, because Ether stops a hash after ten minutes
  ([ADR-0033](adr/0033-adopt-ether-v0.3.17.md)).
- **A download** goes through `http.fetchToCache`, which stores it in the blob cache and returns its
  digests from the same host-side pass; the SHA-1 (or CRC32 together with size) must match.
- **A member of an archive** is extracted host-side (`archive.extract`) and checked the same way;
  ZIP, 7z and RAR are readable.
- A file that verifies is remembered by digest (`verified:v2:<sha1>`), so every later play is a blob
  read.
- **Trusted by name** — a copy from a set r-Roms names (an archive.org item or a Minerva set), when no
  member has the catalogue's checksum, is served on a **confident match**: the same title, every region
  it names one the catalogue names, the same revision, disc and special tags (Beta, Proto, Demo, …),
  and a format the platform plays, compressed disc images included (RVZ, CHD, …). Exactly one member
  must pass. A member in the catalogue's format is served as itself; another format is served as the
  whole archive, which the client unpacks. No checksum is declared, and the label says it was matched
  by name; the choice is kept as `trusted:v1:<sha1>` ([ADR-0049](adr/0049-trust-r-roms-sets-by-name.md)).
- **The quickest load wins** ([ADR-0050](adr/0050-quickest-load-first.md)). Every accepted copy,
  checksum-proven or trusted, goes in one tier, so Ether orders them by its measured delivery speed;
  a cached copy stays first. On archive.org, a checksum-proven file a job would download gives way to a
  trusted archive of the same game no larger than 0.8 of it (`QUICKER_TRUSTED_RATIO`). A RomM client
  is then told that archive, its name and size, and downloads it whole through a `quicker` ticket
  ([ADR-0070](adr/0070-the-listing-names-the-quicker-copy.md)). On a disc platform the same holds for
  a game with no checksum-proven file at all: its trusted set's archive is listed and served whole (#5).
  Where the listing names the catalogue's file instead, a trusted archive is never served whole under it.
- **Downloads** a job makes run on six connections (`FETCH_CONNECTIONS`,
  [ADR-0048](adr/0048-follow-integration-0323.md)); a range that lands on another archive.org replica
  falls back to one ([ether#855](https://github.com/braedonsaunders/ether/issues/855)).
- **A name match outside a trusted set** is not offered from archive.org when no check could confirm it
  ([ADR-0121](adr/0121-no-archive-org-file-on-its-name-alone.md)). From Minerva it is offered last, and Ether
  checks it against the catalogue's checksum.
