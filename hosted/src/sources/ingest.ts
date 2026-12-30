// Ingest: fetch a source, parse it, pack it, store it — one platform per call.
//
// The plan calls for building the catalogue on the fly rather than shipping it,
// so this is what happens at setup and what a re-run repeats. Three constraints
// shape it:
//
// 1. **One platform per call.** Each job call is bounded by the slice the caller
//    chooses, not the whole grant, so progress moves. Parsing one softlist
//    measures 30-90 ms in Node, so a platform is a safe unit and the whole set is
//    not. Progress lives in KV, so an interrupted run resumes at the platform it
//    had reached rather than restarting.
// 2. **A platform is written atomically.** Hash tables and games go first and the
//    metadata goes last, so a crash mid-write leaves the previous revision in
//    force. The same rule the SQLite ingest follows.
// 3. **Unreadable sources are named, not skipped silently.** A ZIP, a platform
//    with no pinned source, and a parse failure each get a state and a reason, so
//    "the library is missing a console" is a sentence with a cause.

import { parseDat, DatFormatError, type DatRecord } from "./dat.ts";
import { BlobStore, type CachedArchive } from "./blob.ts";
import { HasheousError, convertDump, signaturesInMember, type ConvertOptions, type ConvertedDump, type RomSignature } from "./hasheous.ts";
import {
  CONVERT_MS_PER_SIGNATURE,
  DUMP_READ_FORMAT,
  keptReadKey,
  parseKeptRead,
  pileTexts,
  unreadableNote,
  type KeptRead,
} from "./dump-pile.ts";
import { FLUX_TRACK, SHEET } from "./disc-files.ts";
import { isDiscPlatform, resolvePlatform } from "./platforms.ts";
import { DEFAULT_LISTED, LISTED_KINDS, asTranslation, isKept, releaseKind, type ReleaseKind } from "./release-kinds.ts";
import { IndexStore, type PlatformMeta, type StoredGame, type StoredPart } from "./store.ts";
import { parseQualifiers, partOrder, baseName, groupName } from "./titles.ts";
import { assignIds, gameDigest, identityKey } from "./ids.ts";
import type { Host, KvService } from "../host.ts";
import { adoptPrebuilt } from "./prebuilt.ts";
import { packRecords } from "../packed.ts";
import { PINNED_PLATFORMS, type PinnedSource } from "./pinned.ts";
import { cartridgesOnly, foldBuilds, mergedHeader, mergeProviders, oneFormPerFile, withoutOthers, type MergeOptions, type MergeReport, type ProviderRecords } from "./merge.ts";
import { utf8Decode } from "./bytes.ts";
// @full-only
import { CATALOGUE_URL, PS3_ADD_ONS, PS3_CATALOGUE, PSN_PLATFORM, parseCatalogue, psnGames } from "./psn.ts";
// @end-full
import { appendAll } from "../guest-limits.ts";
import { grouped } from "../numbers.ts";
import type { RaPatch } from "./rapatches.ts";
import type { RhdnPatch } from "./romhacking.ts";
// @full-only
import { ENROMS_ZIPPED_SLUGS, enRomsDatUrl, enRomsDiscGames, enRomsOf, pinnedDiscRecord } from "./enroms.ts";
import { MINERVA_PAGE_SETS } from "./minerva-digests.ts";
import { alternateZips, itemFileRecord, itemSetRecord, readSetTitles, type SetTitle } from "./item-files.ts";
import { RA_PATCH_PLATFORMS, raPatchRecords } from "./rapatches.ts";
import { RHDN_PLATFORMS, rhdnRecords } from "./romhacking.ts";
// @end-full

/**
 * The platforms whose dumps hold PlayStation downloads by product id (`ConvertOptions.notPlayStation`).
 *
 * **Not PSP** (2026-12-18): its dump's files under a product id's folder are no game it plays. They
 * are updates, DLC data and themes (`.PAC`, `.SPRX`, `.PTF`, `.AT3`; not one `EBOOT.PBP`), and its
 * games are the disc images beside them. Measured on the PSP dump: 344 games were such files alone,
 * and 6 discs carried one beside their image (a theme, a PC Engine port's `CONTENT.DAT`).
 */
const PLAYSTATION_PLATFORMS: ReadonlySet<string> = new Set(["psx", "ps2", "ps3", "ps4", "psvita"]);

/**
 * Cartridge platforms whose catalogue is No-Intro's, read from a Hasheous dump one file to a game
 * (`ConvertOptions.oneFilePerGame`), with the file forms they take in order of preference (`null`:
 * the platform's own extensions, in its order).
 *
 * **Why not MAME's software lists, which these used to be.** MAME lists a cartridge as the machine
 * sees it: NES, ColecoVision and large SNES and Mega Drive carts are split into chip dumps, N64 is
 * stored in another byte order, and names are MAME's. archive.org's sets and emulators hold No-Intro
 * files, so those games could never be found or verified: measured on 2026-11-22, 0 of 6 NES games and
 * 21 of 45 games across 15 such platforms played. No-Intro's dumps also hold more games on every
 * platform here (N64 2,488 against MAME's 983, Lynx 667 against 119). Left on MAME: platforms whose
 * No-Intro dump on Hasheous is thinner than MAME's list (Atari 2600, ColecoVision, Vectrex, Channel F)
 * or absent (Mega Duck).
 *
 * No-Intro only: where a game has no No-Intro entry Hasheous falls back to TOSEC, whose bad dumps and
 * hacks (`[b]`, `[h]`) are not a library. Where No-Intro has one cartridge in two forms, the first
 * listed wins: headered `.nes` over `.unh`, `.lnx` over `.lyx`, `.a78` over `.bin`, `.z64` over `.v64`.
 */
export const ONE_FILE_PER_GAME: ReadonlyMap<string, readonly string[] | null> = new Map<string, readonly string[] | null>([
  ["nes", null],
  ["snes", null],
  ["genesis", null],
  ["n64", ["z64", "n64", "v64"]],
  ["gb", null],
  ["gbc", null],
  ["gba", null],
  ["sms", null],
  ["gamegear", null],
  ["sega32", null],
  ["sg1000", null],
  ["tg16", null],
  ["supergrafx", null],
  ["lynx", ["lnx", "lyx", "o"]],
  ["jaguar", null],
  ["atari5200", null],
  ["atari7800", ["a78", "bin"]],
  ["intellivision", null],
  ["virtualboy", null],
  ["wonderswan", null],
  ["neo-geo-pocket", null],
  ["neo-geo-pocket-color", null],
  ["pokemon-mini", null],
  ["mega-duck-slash-cougar-boy", ["bin"]],
  ["64dd", ["ndd", "d64"]],
]);

/**
 * Platforms whose dump is read for one signature source only, beside the one-file-per-game ones
 * (which read No-Intro). A dump that mixes sources otherwise gives each game its best, so a platform
 * whose No-Intro games are a few hundred among thirty thousand TOSEC ones lists mostly the TOSEC ones,
 * which archive.org holds no per-file set for. Measured 2026-11-23: Atari ST, 433 No-Intro and 31,223
 * TOSEC games in `Atari ST_STE`; the index's sets are No-Intro's.
 *
 * Deliberate, not read from `dat-sources.json`'s `signature` notes: those were never enforced, and on
 * the disc platforms that name one, enforcing it would drop most of the catalogue.
 */
export const SIGNATURE_PINNED: ReadonlyMap<string, string> = new Map([
  // Atari ST was pinned to No-Intro here (433 of its 31,223 games) until every provider was merged
  // and junk left out (DAT study, 2026-12-09): it now lists TOSEC's games as well.
  // Also one file per game (above); pinned here as well so its earlier mixed import is replaced: the
  // pin is what `reimportWork` compares. Measured 2026-11-23: the mixed import listed the drive's
  // firmware and picked, for F-Zero X - Expansion Kit, the one of No-Intro's two dumps that no
  // archive.org or Minerva set holds.
  ["64dd", "NoIntros"],
]);

/** The signature a platform's import is pinned to, or "" for each game's best. */
export function pinnedSignature(slug: string): string {
  return SIGNATURE_PINNED.get(slug) ?? "";
}

export const PROGRESS_KEY = "ingest:v1:progress";
/**
 * Each platform's own progress entry, beside the shared record: written only by that platform's
 * import, so it survives two imports finishing at once (ADR-0022). Not under `PROGRESS_KEY`, whose
 * prefix the dump cursors are listed by.
 */
export const PLATFORM_PROGRESS_PREFIX = "ingest:v1:platform:";

export function platformProgressKey(slug: string): string {
  return `${PLATFORM_PROGRESS_PREFIX}${slug}`;
}

/**
 * The version of what an import **produces** from an unchanged source.
 *
 * Bump it whenever grouping, packing, the game-shard layout, id assignment or anything else in
 * `ingestPlatform` changes the stored result. Each platform records the format that built it
 * (`PlatformMeta.format`; absent counts as 0), and `maintain` re-imports a platform whose format is
 * older — one per slice — so a fix reaches an existing install without an owner pressing Build and
 * without waiting for the upstream file to move. It is the import-side twin of `ITEM_SHAPE`, which
 * does the same for publishing.
 *
 * **A bump does not read a Hasheous dump again** when its bytes are unchanged: the import converts
 * the signatures its last read kept (ADR-0021). What a read *extracts* from a member is versioned
 * separately, by `DUMP_READ_FORMAT` (`dump-pile.ts`); bump that instead when it changes.
 *
 * | Format | Change |
 * | --- | --- |
 * | 1 | first released layout |
 * | 2 | Hasheous dumps: duplicates removed within the chosen source, a `.bin` and its `.cue` kept as
 * |   | one game, MAMERedump CHD hashes and MAME `<disk>` entries left out (ADR-0018) |
 * | 3 | ids hash the full title, region and revision included, and collisions are settled by file |
 * |   | digest rather than DAT order, so regional releases no longer trade ids (`ids.ts`) |
 * | 4 | Hasheous dumps on disc platforms: store downloads (`.pkg`, `.rap`, `.edat`, `.pbp`) left out
 * |   | before each game's source is chosen; the header names the sources the games came from |
 * | 5 | Hasheous dumps on disc platforms: a console's title downloads (Wii and Wii U NUS contents,
 * |   | `tmd`, `cetk`, title keys) left out the same way, so Wii U and Wii list discs rather than
 * |   | eShop, update and DLC folders (`isTitleContent`, ADR-0018 note) |
 * | 6 | the index's bulk moves from KV to one blob-cache blob per platform, read by range, and ids to |
 * |   | one KV record (`idx:v1:taken`); each import deletes its platform's KV bulk (ADR-0024) |
 * | 7 | cartridge platforms read one file to a game (`ONE_FILE_PER_GAME`, ADR-0039): an untagged file
 * |   | name takes its record's region, and BIOS files are left out |
 * | 8 | that region names the file as well as the game, so Ether finds the archive member by it |
 * | 9 | an untagged No-Intro name takes another source's No-Intro-shaped name for the same SHA-1,
 * |   | revision and every region included (`taggedName`): three Game Boy dumps were one name |
 * | 10 | each dump of one Hasheous game carries that game as its parent (`cloneOf`), so 1G1R joins
 * |    | releases filed under different titles (`6 Golden Coins` and `6-tsu no Kinka`) |
 * | 11 | a console's download contents (`isTitleContent`) and SpotPass downloads (`isSpotPass`) are
 * |    | left out on every platform, not only disc ones: 3,474 of 3DS's 5,502 published games were
 * |    | eShop CDN folders no emulator runs, and 194 SpotPass packs. **3DS only** |
 * | 12 | 3DS install packages (`.cia`) left out: no client launches one (ADR-0042). **3DS only** |
 * | 13 | disc platforms prefer Redump's checksums to No-Intro's (`DISC_SIGNATURE_SOURCES`): every copy
 * |    | of a disc the plugin can fetch is Redump's dump. Measured over every disc dump on 2026-11-25,
 * |    | it changes PSP (633 games), Wii (49), GameCube (11) and 3DO (1), and nothing else |
 * | 14 | each part carries other trusted sources' SHA-1s for the same file (`altSha1`), so a copy of |
 * |    | either dump verifies. Measured over all 58 Hasheous dumps (2026-11-25): PSP 403 files, Amiga 18 |
 * |    | (No-Intro and TOSEC `.ipf` disks), and no other platform: elsewhere the groups name files apart |
 * | 15 | a track belongs to its disc when a Hasheous game's releases are told apart (`trackFree`): a
 * |    | game filed with its demo, beta or other pressings is one game per release, not one set of
 * |    | every release's tracks. Measured on the published catalogue (2026-11-28): 1,059 games held
 * |    | more than one release's sheet, across twelve platforms; PlayStation's Dead or Alive (USA) was
 * |    | 81 files of three releases |
 * | 16 | a MAME list's nameless `<rom>` with no checksum (a `continue` or `fill` row) is not a file
 * |    | (`dat.ts`). Measured on the published catalogue (2026-11-28): 88 sets held one, on arcade,
 * |    | MSX, C16, C64 and Videopac, and none could be laid out as a ZIP |
 * | 17 | only the kinds of release the owner lists (`sources/release-kinds.ts`: by default no bad dumps,
 * |    | hacks, pirate copies, cracks, trainers, BIOS, programs or demos), and a libretro DAT's forms the
 * |    | platform does not play dropped where the DAT lists another (`playedForms`). Measured (DAT study,
 * |    | 2026-12-09): NES listed 7,358 games, 2,040 of them pirate copies, demos, programs or bad dumps |
 * | 18 | every provider merged (`sources/merge.ts`): a dump's unchosen No-Intro, Redump and TOSEC records
 * |    | and the platform's further sources (`also`: libretro's No-Intro and Redump DATs, a MAME list) add
 * |    | the releases and the good copies the first source lacks; Atari ST and Atari 8-bit read every
 * |    | label. Measured offline (2026-12-09): NES 5,320 to 7,710 games (2,339 from TOSEC, most of them
 * |    | fan translations) and 1,787 more accepted copies; Atari ST 433 to 7,754; Atari 8-bit to 5,673 |
 * | 19 | a homebrew's development builds fold to its newest (`foldBuilds`): NES's 1,680 aftermarket
 * |    | entries are 1,188 games |
 * | 20 | the disks, tapes and parts of one game are one game (`groupName`): a No-Intro `(Disk 1)`, a TOSEC
 * |    | `(Part 1 of 2)`, `(Tape 1 of 2)` or `(Side A)`; a BIOS updater is a program, and a translation's
 * |    | `[v…]` version is not a virus. Library audit (2026-12-10): 16 games were listed once per piece |
 * | 21 | a record's flags and name judged together, the worse kind winning, and a Hasheous record by its
 * |    | game's name too (`releaseKind`). Stored-catalogue audit (2026-12-10): 107 bad dumps, hacks,
 * |    | overdumps and pirate copies of translations, and 21 BIOS sets named only by their game |
 * | 22 | 21's kinds in every dump: 21 converted the kept reads again, whose kinds were judged when they were
 * |    | read, so a platform from a Hasheous dump kept them (`DUMP_READ_FORMAT` 6 reads each dump again) |
 * | 23 | every kind of release imported, each game marked with its kind; the default kinds merged, folded |
 * |    | and grouped together and each other kind on its own; the owner's choice of kinds acts at |
 * |    | publish, so one catalogue serves every choice (ADR-0076). Game shards carry the kind (`gp3:`) |
 * | 24 | a PlayStation download filed in another platform's dump left out (`notPlayStation`): the PET dump |
 * |    | listed a PSN game's 1,261 files as one game |
 * | 25 | the built catalogue carries each platform's metadata file (`catalogue-metadata.ts`, ADR-0081): |
 * |    | each game's ids elsewhere, from the Hasheous dump's matched `Metadata[]`, and LaunchBox's text, |
 * |    | images and other names (`scripts/catalogue-launchbox.ts`). The import itself is |
 * |    | unchanged; the format moves so installs adopt the release that holds the file |
 * | 26 | PlayStation 3 lists PSN games beside its discs (`psn.ts`, ADR-0090): No-Intro's package records |
 * |    | that NoPayStation's games catalogue serves, each with its licence |
 * | 27 | a free PSN trial whose unlock NoPayStation's add-ons catalogue serves is listed as the full |
 * |    | game: the trial, the unlock's package and its licence (`psn.ts`, ADR-0090) |
 * | 28 | the platforms with an En-ROMs collection ZIP list its fan translations (`enroms.ts`, ADR-0091): |
 * |    | archive.org's zipped DATs, read with the archive.org account, each game a translation. **Only |
 * |    | the platforms of `ENROMS_COLLECTIONS`' enabled rows** (`ENROMS_SLUGS`) |
 * | 29 | a fan translation borrows its original game's metadata in the built catalogue's metadata file |
 * |    | (`borrowFromOriginals`, ADR-0091). The import itself is unchanged; the format moves so installs |
 * |    | adopt the release that holds the file. **Only the platforms where a translation borrowed** |
 * | 30 | the disc platforms list En-ROMs' translations (ADR-0091): each `<disk>` a game of one CHD, joined |
 * |    | to its file pinned in the collection (`enroms-disc-files.ts`). **Only `ENROMS_DISC_SLUGS`** |
 * | 31 | a cartridge a merged DAT lists in several forms is one file, the form `ONE_FILE_PER_GAME` ranks |
 * |    | first (`oneFormPerFile`): Jaguar's `.j64`/`.rom`, Lynx's `.lnx`/`.lyx`, 7800's `.a78`/`.bin` and |
 * |    | N64's `.z64`/`.v64` were each one game of two files no play could make whole. **Only the |
 * |    | platforms where catalogue-30 held such a game** |
 * | 32 | PlayStation 3 lists En-ROMs' translations (an ISO, then the packages beside it), and a 3DS |
 * |    | translation its `.cia` update or DLC after its `.3ds` (`enRomsDiscGames`, ADR-0091 decision 18); |
 * |    | Xbox lists En-ROMs' translations, each an XISO. **Only `ps3`, `3ds` and `xbox`** |
 * | 33 | a TOSEC disc's sheet and image kept as two files when the dumps are merged (`gamesOf` in |
 * |    | `merge.ts`): `X.ccd` and `X.img`, or `X.cue` and `X.iso`, were one file, and the game was listed |
 * |    | as its sheet alone (1,322 games in `catalogue-30`); and a TOSEC GDI's `trackNN` files kept as its |
 * |    | own game's, in every form its sheet names (`discSheetOf` in `hasheous.ts`), not each a game of |
 * |    | its own. **Only the platforms whose import changed** |
 * | 34 | a cartridge platform lists cartridges (`cartridgesOnly`): Genesis's soundtrack CD and karaoke disc, |
 * |    | 32X's Sega CD 32X game and Jaguar's 32 Jaguar CD games are left out; a cart a dump names twice in |
 * |    | different case is one file (`oneFormPerFile`), not a set of both; and Videopac leaves out the |
 * |    | carts Odyssey 2 and Videopac G7400 list (`withoutOthers`). **Only the platforms that changed** |
 * | 35 | no game of what no emulator plays: a DS Download Play beacon (`isBeacon`, 342 games of a beacon |
 * |    | alone, 206 a game's second file) and, on PSP, the files under a product id's folder, which are |
 * |    | updates, DLC data and themes (`PLAYSTATION_PLATFORMS`; 343 games, 7 discs carried one). **Only |
 * |    | `nds` and `psp`** |
 * | 36 | a game's releases are each a game of their own pieces (`releaseStem`, `splitReleases` in |
 * |    | `hasheous.ts`): one title under several tags, or on a disc platform discs each named in full |
 * |    | (Xbox's `Gunvalkyrie`, Amiga's AGA and ECS disks, a C64 program's cracks); a floppy program in |
 * |    | several forms keeps the first its platform's extensions rank (C64's `.d64` over `.t64` and |
 * |    | `.prg`); a prototype is named by its file, not the release it is filed as (Saturn's `Bedlam`). |
 * |    | **Only the platforms whose build changed** |
 * | 37 | 2026-12-18: a game's search line carries its set's short name, so a search by the name a client shows |
 * |    | (`pbobblen`) finds it (`writePlatform`). **Only `arcade`**, whose sets are listed by that name |
 * | 38 | 2026-12-18: the built catalogue carries `<slug>.minerva.json`, the Minerva files whose page SHA-1 |
 * |    | its catalogue holds (`minerva-digests.ts`), which a play serves on that checksum and 1G1R counts as |
 * |    | held. The import itself is unchanged; the format moves so installs adopt the release that holds |
 * |    | the file. **Only `MINERVA_PAGE_SETS`' platforms** |
 * | 39 | 2026-12-18: DOS has a catalogue, the Total DOS Collection's game ZIPs read from archive.org's |
 * |    | file list of the item (`files`, `item-files.ts`, ADR-0096). **Only `dos`** |
 * | 40 | 2026-12-19: arcade is FinalBurn Neo's games, each its full non-merged `<short name>.zip` from the
 * |    | set r-Roms names, by archive.org's SHA-1 of it and named by FinalBurn Neo's DAT (`itemSetRecord`,
 * |    | ADR-0099); it was MAME's Neo Geo list alone. **Only `arcade`** |
 * | 41 | 2026-12-19: RetroAchievements' hacks and translations, each a game of its own made at play by |
 * |    | patching its base (`rapatches.ts`, ADR-0101), and the built catalogue carries |
 * |    | `<slug>.rapatches.json`, how to make each. Also, before 41 was published: no game of sheets |
 * |    | alone (`gamesOf` in `merge.ts`; 266 Dreamcast games were a ZIP of `.gdi` files); a Hasheous |
 * |    | game under a numbered name (`x040 - `) read as its title (`unnumbered` in `hasheous.ts`; 11 3DS |
 * |    | games were two releases or regions in one); a file two games name alike listed once. **Only |
 * |    | `RA_PATCH_PLATFORMS`' platforms and those whose import changed** |
 * | 42 | 2026-12-19: a bootleg is a pirate copy and a tag naming a hack anywhere is a hack (`releaseKind`): |
 * |    | MAME's and FinalBurn Neo's `(bootleg)`, `(Chinese bootleg)`, `(Playable Boss, Hack)`, `(hack of …)`, |
 * |    | so the Pirate copies and Hacks switches leave them out. Measured on catalogue-41: arcade 954 |
 * |    | pirate and 465 hack, TurboGrafx-CD 1 pirate, SNES 3, Atari 2600, GBA, Genesis and Vectrex 1 hack |
 * |    | each. **Only those seven** |
 * | 43 | 2026-12-19: Romhacking.net's hacks and translations, each a game of its own whose file a scan made |
 * |    | and hashed by applying its patch (IPS, BPS or UPS) to its catalogue base (`romhacking.ts`, |
 * |    | ADR-0105), and the built catalogue carries `<slug>.romhacking.json`, how to make each. **Only |
 * |    | `RHDN_PLATFORMS`' platforms** |
 * | 44 | 2026-12-20: a Romhacking.net game is named by the build (`rhdnTitle`), not the scan: a variant's |
 * |    | language and version are its patch file's when it names them (`(Unl T+Fr).ips` is French), and a |
 * |    | game in a known language drops its base's language tags. Measured on catalogue-43's 10,106: 241 |
 * |    | change language (64 variants by their file, 177 translations losing the base's tags), 298 version; |
 * |    | with the owner's kinds 1G1R keeps 3 other games (NES RHDN 6661, 6662, 6665's `T+Eng`). **Only |
 * |    | `RHDN_PLATFORMS`' platforms** |
 * | 45 | 2026-12-25: no two files of a game share a name (`distinctFiles`), so its ZIP unpacks to every file |
 * |    | it lists. Measured on catalogue-44: 277 games of 369,580, now 353, all but 10 with a file |
 * |    | under the id they had. **Only the fourteen platforms holding one** |
 */
export const INGEST_FORMAT = 45;

/**
 * Formats whose change reached only some platforms (`formatWanted`). Every other format reached every
 * platform. Format 11 changes only what Nintendo's download sets put in the 3DS dump (DS's published
 * games held none, checked 2026-11-24), so the other 72 are not re-imported for it, which would take
 * hours for nothing.
 */
const FORMAT_PLATFORMS: ReadonlyMap<number, ReadonlySet<string>> = new Map([
  [11, new Set(["3ds"])],
  [12, new Set(["3ds"])],
  [13, new Set(["psp", "wii", "ngc", "3do"])],
  [14, new Set(["psp", "amiga"])],
  [16, new Set(["arcade", "msx", "c16", "c64", "videopac"])],
  [27, new Set(["ps3"])],
  // The platforms with an enabled En-ROMs collection ZIP, from the table itself. Enabling another row
  // later is a new format for its platform, not this one; the table's test lists the slugs, so a change shows.
  // @full-only
  [28, new Set(ENROMS_ZIPPED_SLUGS)],
  // @end-full
  // Where a translation borrowed its original's metadata, measured on local builds of the En-ROMs platforms
  // and on catalogue-27's other platforms (2026-12-17); DS's 74 translations found no original.
  [
    29,
    new Set([
      // @full-only
      ...[...ENROMS_ZIPPED_SLUGS].filter((slug) => slug !== "nds"),
      // @end-full
      ...["3do", "amiga", "atari-st", "atari800", "c64", "lynx", "ngc", "psp", "psx", "saturn", "sega32", "segacd", "vic-20"],
    ]),
  ],
  // The thirteen disc platforms whose En-ROMs files were first pinned and read.
  [30, new Set(["3do", "3ds", "dc", "neo-geo-cd", "ngc", "pc-fx", "ps2", "psp", "psx", "saturn", "segacd", "turbografx-cd", "wii"])],
  [32, new Set(["ps3", "3ds", "xbox"])],
  // Measured on catalogue-30 (2026-12-18): 80 Jaguar, 3 Lynx, 6 Atari 7800 and 1 N64 games of one file in two forms.
  [31, new Set(["jaguar", "lynx", "atari7800", "n64"])],
  // Where a TOSEC disc's sheet and image had been one file, measured by importing each pinned dump
  // before and after the change (2026-12-18).
  [33, new Set(["3do", "amiga", "dc", "neo-geo-cd", "pc-fx", "philips-cd-i", "ps2", "psp", "psx", "saturn", "segacd", "turbografx-cd"])],
  // Measured on catalogue-32 (2026-12-18): the cartridge platforms holding a disc, the two holding a cart
  // named twice in different case, and Videopac.
  [34, new Set(["genesis", "jaguar", "sega32", "snes", "gamegear", "videopac"])],
  // Measured by importing the NDS and PSP dumps before and after the change (2026-12-18): NDS 17,148
  // games to 16,856, PSP 6,219 to 5,876.
  [35, new Set(["nds", "psp"])],
  // Measured by building every platform before and after the change (2026-12-18): those whose games changed.
  [36, new Set(["3do", "3ds", "acpc", "amiga", "arduboy", "atari-st", "atari800", "c128", "c64", "dc", "enterprise", "mac", "nds", "neo-geo-cd", "ngc", "pc-8000", "pc-fx", "philips-cd-i", "ps2", "ps3", "psp", "psx", "saturn", "segacd", "sharp-x68000", "supervision", "turbografx-cd", "vic-20", "wii", "wiiu", "xbox"])],
  // The one platform whose sets are listed by their short name (`setArchive`).
  [37, new Set(["arcade"])],
  // The platforms whose Minerva pages the build reads, from the table itself.
  // @full-only
  [38, new Set(Object.keys(MINERVA_PAGE_SETS))],
  // @end-full
  // The one platform read from an archive.org item's file list.
  [39, new Set(["dos"])],
  // The one platform read from an item of sets named by a DAT.
  [40, new Set(["arcade"])],
  // The platforms whose RetroAchievements patches the build reads, from the table itself.
  // With the platforms whose import changed for sheets alone, numbered names and files named twice,
  // measured by importing every pinned dump before and after the change (2026-12-19).
  // @full-only
  [41, new Set([...Object.keys(RA_PATCH_PLATFORMS), "3do", "3ds", "amiga", "c64", "dc", "nds", "philips-cd-i", "psp", "saturn", "segacd", "turbografx-cd", "wiiu"])],
  // @end-full
  // @marketplace  [41, new Set(["3do", "3ds", "amiga", "c64", "dc", "nds", "philips-cd-i", "psp", "saturn", "segacd", "turbografx-cd", "wiiu"])],
  // The platforms holding a game whose kind the bootleg and hack tags change, measured on catalogue-41
  // (2026-12-19) by comparing each game's kind by name before and after.
  [42, new Set(["arcade", "turbografx-cd", "atari2600", "gba", "genesis", "snes", "vectrex"])],
  // The platforms whose Romhacking.net results the build reads, from the table itself.
  // @full-only
  [43, new Set(RHDN_PLATFORMS)],
  // @end-full
  // The same platforms: their Romhacking.net games' names.
  // @full-only
  [44, new Set(RHDN_PLATFORMS)],
  // @end-full
  // The platforms with a game listing two files of one name, counted on catalogue-44 (2026-12-25).
  [45, new Set(["amiga", "arduboy", "atari-st", "c64", "dc", "enterprise", "mac", "philips-cd-i", "ps2", "ps3", "psp", "tic-80", "wii", "zxs"])],
  [15, new Set(["3do", "amiga", "dc", "mac", "neo-geo-cd", "pc-fx", "philips-cd-i", "psx", "saturn", "segacd", "sharp-x68000", "turbografx-cd"])],
]);

/** The import format a platform must be at: the newest one whose change reached it. */
export function formatWanted(slug: string): number {
  let format = INGEST_FORMAT;
  while (FORMAT_PLATFORMS.get(format)?.has(slug) === false) format -= 1;
  return format;
}

/**
 * `partial` means a dump was read as far as this slice's budget allowed and the next slice
 * continues from the recorded cursor. It is deliberately **not** `failed` (which is retried only
 * after an hour) and not `ingested` (which would publish half a platform).
 */
export type PlatformState =
  | "pending"
  | "ingested"
  | "unavailable"
  | "skipped"
  | "failed"
  | "partial";

export interface PlatformProgress {
  state: PlatformState;
  /** Records read, games produced, and why it failed. */
  records?: number;
  games?: number;
  rejected?: number;
  detail?: string;
  /**
   * Members of a dump that could not be read, and why, when any were lost.
   *
   * Said here rather than only counted in the cursor: a dump that lost a fifth of its members to
   * names Ether refuses still ingests, and without this its status looked like a complete read.
   */
  unreadable?: number;
  unreadableReason?: string;
  at?: string;
}

export interface IngestStatus {
  running: boolean;
  startedAt: string;
  updatedAt: string;
  platforms: Record<string, PlatformProgress>;
  /** Counts, so a setup step can answer without walking the map. */
  done: number;
  total: number;
  games: number;
  records: number;
}

/** The unit of work: everything one platform needs, and nothing else. */
export interface IngestStep {
  slug: string;
  state: PlatformState;
  games: number;
  records: number;
  /** Platforms still to do after this one. */
  remaining: number;
  detail?: string;
}

function emptyStatus(): IngestStatus {
  return {
    running: false,
    startedAt: new Date().toISOString(),
    updatedAt: "",
    platforms: {},
    done: 0,
    total: PINNED_PLATFORMS.length,
    games: 0,
    records: 0,
  };
}

/**
 * A DAT's records without the forms of a game the platform does not play, where the DAT lists both.
 *
 * No-Intro's Famicom Disk System DAT lists most disks twice under one name, `.fds` and `.qd`
 * (399 and 290 files, DAT study, 2026-12-09); read whole, each became a two-file game served as a ZIP.
 * A name whose files are all in other forms is kept as it is: a game is never dropped for its
 * extension alone, except in `strict` mode, which keeps only the played forms (a DAT whose other files are
 * documents). Not for MAME's lists, whose files are chip names.
 */
export function playedForms(records: readonly DatRecord[], extensions: readonly string[], options: { strict?: boolean } = {}): DatRecord[] {
  if (extensions.length === 0) return [...records];
  const played = (record: DatRecord): boolean => {
    const name = record.romName.toLowerCase();
    const dot = name.lastIndexOf(".");
    return dot >= 0 && extensions.includes(name.slice(dot + 1));
  };
  if (options.strict === true) return records.filter(played);
  const named = new Set<string>();
  for (const record of records) if (played(record)) named.add(record.gameName);
  return records.filter((record) => played(record) || !named.has(record.gameName));
}

/**
 * The kinds converted, merged and grouped together, in the order an import stores their games: plain
 * games with the kinds listed by default (fixes and fan translations), as every import made them
 * before ADR-0076, then each other kind on its own. The default catalogue is therefore the one an
 * import of only the default kinds makes, ids included (`assignIds` gives the first group its ids first).
 */
export const KIND_GROUPS: ReadonlyArray<ReadonlyArray<ReleaseKind | null>> = [
  [null, ...DEFAULT_LISTED],
  ...LISTED_KINDS.filter((entry) => !DEFAULT_LISTED.has(entry.kind)).map((entry) => [entry.kind]),
];

function groupOf(kind: ReleaseKind | null | undefined): number {
  const at = KIND_GROUPS.findIndex((group) => group.includes(kind ?? null));
  return at < 0 ? 0 : at;
}

/**
 * A dump's signatures converted group by group (`convertDump`, `KIND_GROUPS`), each record carrying
 * its signature's kind.
 *
 * Converted apart so that a hack's or a bad dump's records never choose the source, name or file of
 * a plain game: within a Hasheous game they otherwise could. The pin is checked against the whole
 * dump; a group with nothing usable converts to nothing, and only a dump with nothing usable fails.
 */
export function convertKinds(signatures: readonly RomSignature[], options: ConvertOptions): Omit<ConvertedDump, "gamesBySource"> {
  const parts = KIND_GROUPS.map((): RomSignature[] => []);
  for (const signature of signatures) parts[groupOf(signature.kind)]!.push(signature);
  if (options.source !== undefined && !signatures.some((signature) => signature.source === options.source)) {
    // The whole dump lacks the pinned source: `convertDump` says so, naming what it has.
    convertDump(signatures, options);
  }
  const records: DatRecord[] = [];
  const others: ProviderRecords[] = [];
  let header: ConvertedDump["header"] | null = null;
  let failure: unknown = null;
  for (const own of parts) {
    if (own.length === 0) continue;
    let converted: ConvertedDump;
    try {
      converted = convertDump(own, { ...options, partOfDump: true });
    } catch (caught) {
      if (!(caught instanceof HasheousError)) throw caught;
      failure ??= caught;
      continue;
    }
    appendAll(records, converted.records);
    appendAll(others, converted.others);
    header ??= converted.header;
  }
  if (header === null) throw failure ?? new HasheousError("the dump has no readable ROM records");
  return { records, header, others };
}

/** A floppy or tape computer's extensions, best first; none for any other platform. */
function floppyForms(slug: string): readonly string[] {
  const platform = resolvePlatform(slug);
  return platform?.media === "floppy" ? platform.extensions : [];
}

/** One file of a merged group, as a record names it and as the game grouped from it names its part. */
function recordKey(rom: string, sha1: string, crc32: string): string {
  return `${rom}|${sha1}|${crc32}`;
}

/**
 * Every group of kinds' records merged with the other providers', folded and grouped into games,
 * group by group (`KIND_GROUPS`, ADR-0076). A game takes its kind from its files: plain when any file
 * is, otherwise the kind of its first. `accountOnly` holds the games whose every file only En-ROMs
 * lists (ADR-0091): a publish leaves them out when no archive.org account could download them.
 */
export function byKind(
  authority: ProviderRecords["authority"],
  records: readonly DatRecord[],
  providers: readonly ProviderRecords[],
  options: MergeOptions = {},
): { games: StoredGame[]; records: DatRecord[]; report: MergeReport; firstGroup: number; accountOnly: Set<StoredGame> } {
  const report: MergeReport = { games: new Map(), alternates: 0, renamed: 0, folded: 0 };
  const games: StoredGame[] = [];
  const accountOnly = new Set<StoredGame>();
  const kept: DatRecord[] = [];
  let firstGroup = 0;
  const ofGroup = (list: readonly DatRecord[], group: number): DatRecord[] => list.filter((record) => groupOf(record.kind) === group);
  KIND_GROUPS.forEach((_, group) => {
    const own = ofGroup(records, group);
    const theirs = providers.map((provider) => ({ authority: provider.authority, records: ofGroup(provider.records, group) })).filter((provider) => provider.records.length > 0);
    if (own.length > 0 || theirs.length > 0) {
      const merged = theirs.length > 0 ? mergeProviders({ authority, records: own }, theirs, options) : { records: own, report: { games: new Map(), alternates: 0, renamed: 0 } as MergeReport };
      const folded = foldBuilds(merged.records);
      for (const [from, count] of merged.report.games) report.games.set(from, (report.games.get(from) ?? 0) + count);
      report.alternates += merged.report.alternates;
      report.renamed += merged.report.renamed;
      report.folded = (report.folded ?? 0) + folded.folded;
      const kinds = new Map<string, ReleaseKind | null>();
      /** Files only En-ROMs lists (`mergeProviders` keeps that authority on them). */
      // @full-only
      const enRoms = new Set<string>();
      // @end-full
      for (const record of folded.records) {
        const key = recordKey(record.romName, record.sha1, record.crc32);
        if (!kinds.has(key) || (record.kind ?? null) === null) kinds.set(key, record.kind ?? null);
        // @full-only
        if (record.authority === "enroms") enRoms.add(key);
        // @end-full
      }
      for (const { game, records: files } of groupRecords(folded.records)) {
        const keys = files.map((file) => recordKey(file.romName, file.sha1, file.crc32));
        const own = keys.map((key) => kinds.get(key) ?? null);
        const kind = own.includes(null) ? null : own[0]!;
        if (kind !== null) game.kind = kind;
        // @full-only
        if (keys.every((key) => enRoms.has(key))) accountOnly.add(game);
        // @end-full
        games.push(game);
      }
      appendAll(kept, folded.records);
    }
    if (group === 0) firstGroup = games.length;
  });
  return { games, records: kept, report, firstGroup, accountOnly };
}

/**
 * Ids for a platform's games, the first `first` (the default kinds, `byKind`) chosen before the rest,
 * so a hack or a bad dump never takes an id a default game would have had.
 */
function assignGrouped(slug: string, subjects: Parameters<typeof assignIds>[1], first: number, held: { has(id: number): boolean }): number[] {
  const head = assignIds(slug, subjects.slice(0, first), held);
  if (first >= subjects.length) return head;
  const taken = new Set(head);
  const tail = assignIds(slug, subjects.slice(first), { has: (id) => taken.has(id) || held.has(id) });
  return [...head, ...tail];
}

/**
 * Group records into games.
 *
 * A record is a file; a game is the item a client sees. Grouping is on the
 * **disc-free, hash-free** name, which is what joins "Game (Disc 1)" to
 * "Game (Disc 2)" — dump authorities publish those as separate records, so
 * grouping on the published name turns one game into three.
 *
 * Parts are ordered by which piece of media they are, not by the order the DAT
 * listed them: a playlist built from DAT order would otherwise open on disc 3.
 * A cartridge's chip files have no such marker, so they fall back to name order
 * and are never treated as a sequence.
 */
export function groupGames(records: DatRecord[]): StoredGame[] {
  return groupRecords(records).map(({ game }) => game);
}

/** {@link groupGames}, each game with the records its parts came from, in the parts' order. */
function groupRecords(records: readonly DatRecord[]): Array<{ game: StoredGame; records: DatRecord[] }> {
  const byKey = new Map<string, DatRecord[]>();
  // A game's records arrive together and share a name, so the last name's key is usually the answer.
  let lastName: string | null = null;
  let lastKey = "";
  for (const record of records) {
    // `groupName`, not `baseName`: the dump-hash tail that keeps alternates apart must survive
    // grouping, or two complete files become one game with two parts (see `groupName`).
    if (record.gameName !== lastName) {
      lastName = record.gameName;
      lastKey = groupName(record.gameName).toLowerCase();
    }
    const key = lastKey || record.romName.toLowerCase();
    const bucket = byKey.get(key);
    if (bucket) bucket.push(record);
    else byKey.set(key, [record]);
  }

  const games: Array<{ game: StoredGame; records: DatRecord[] }> = [];
  /** The games made from fewer files than were listed: only these are looked for under another spelling. */
  const repaired = new Set<StoredGame>();
  for (const bucket of byKey.values()) {
    const order = partOrder(bucket.map((record) => record.gameName));
    for (const files of distinctFiles(order.map((index) => bucket[index]!))) {
      const game = gameOf(files);
      games.push({ game, records: files.map((file) => file.record) });
      if (files.length < bucket.length) repaired.add(game);
    }
  }
  if (repaired.size === 0) return games;
  // **A game that was another one's file twice over is that game.** Wii's `Sengoku Musou 3 - Moushouden`
  // is one ISO listed twice, and `Sengoku Musou 3: Moushouden` the same ISO once. With the repeat gone
  // the two have one identity (`assignIds`), and the one that was whole all along keeps its id.
  const identity = (game: StoredGame): string => `${identityKey(game.title)}|${gameDigest(game.parts)}`;
  const whole = new Set(games.filter(({ game }) => !repaired.has(game)).map(({ game }) => identity(game)));
  return games.filter(({ game }) => !repaired.has(game) || !whole.has(identity(game)));
}

/** One file of a game: its record, and the name the game gives it. */
interface NamedFile {
  record: DatRecord;
  name: string;
}

/**
 * A bucket's records as games in which no two files share a name.
 *
 * **Two files of one name cannot both be unpacked**: a set is downloaded as a ZIP, and the second file
 * of a name overwrites the first on the device. Buckets hold such files because a dump lists a game
 * twice, once as `Jeanne D'Arc` and once as `Jeanne d'Arc`, and grouping compares names without case; or
 * because a list files unrelated games under one title. Names are compared without case here too, as a
 * device's storage does. Measured on catalogue-44: 277 games of 369,580. By what the repeat is:
 *
 * - **The same bytes** are one file, its other accepted checksums joined.
 * - **A disc's second sheet** beside the same image is an alternative of the first; one is kept, as
 *   `disambiguate` keeps one (`hasheous.ts`): the one long enough to name the image (`namesImage`).
 * - **Two discs whose sheets name the same tracks** (two GD-ROM dumps, each a `.gdi` with its `track01.bin`
 *   on) are a game each: a sheet finds its tracks by name, so in one folder neither disc would play, or one
 *   with the other's tracks (`discGroups`).
 * - **A game whose every file has one name** is no set but several whole files: another dump of one
 *   size is another good copy, as the merge treats a further source's (`foldAlternate`), and any other
 *   is a game of its own (TIC-80 lists ten carts called `Motion`).
 * - **Anything else** is a set holding two versions of a file. Each version after the first takes its
 *   checksum into its name and follows the first, so the discs stay in order.
 *
 * Which version keeps the plain name is decided by content, never by the order listed.
 */
function distinctFiles(records: readonly DatRecord[]): NamedFile[][] {
  const plain = (record: DatRecord): NamedFile => ({ record, name: record.romName });
  if (records.length === 1) return [[plain(records[0]!)]];
  const byName = new Map<string, DatRecord[]>();
  for (const record of records) {
    const key = record.romName.toLowerCase();
    const versions = byName.get(key);
    if (versions === undefined) byName.set(key, [record]);
    else {
      const at = versions.findIndex((held) => sameBytes(held, record));
      if (at < 0) versions.push(record);
      else versions[at] = withCopy(versions[at]!, record);
    }
  }
  const names = [...byName.values()];
  if (names.every((versions) => versions.length === 1)) return [names.map((versions) => plain(versions[0]!))];
  const discs = discGroups(names.flat(), records);
  if (discs !== null) return discs.map((disc) => disc.map(plain));
  for (const versions of names) versions.sort((a, b) => (contentKey(a) < contentKey(b) ? -1 : 1));

  if (names.length === 1) {
    const whole: DatRecord[] = [];
    for (const record of names[0]!) {
      const at = record.sha1 === "" || record.size === null ? -1 : whole.findIndex((held) => held.sha1 !== "" && held.size === record.size);
      if (at < 0) whole.push(record);
      else whole[at] = withCopy(whole[at]!, record);
    }
    return whole.map((record, at) => [at === 0 ? plain(record) : { record, name: nameWithTail(record) }]);
  }
  const images = names.filter((versions) => !SHEET.test(versions[0]!.romName));
  const oneImage = images.length > 0 && images.every((versions) => versions.length === 1);
  if (oneImage && images.length === 1) {
    const image = images[0]![0]!.romName;
    for (const versions of names) if (SHEET.test(versions[0]!.romName)) versions.sort((a, b) => Number(namesImage(b, image)) - Number(namesImage(a, image)));
  }
  return [
    names.flatMap((versions) =>
      versions
        .slice(0, oneImage && SHEET.test(versions[0]!.romName) ? 1 : versions.length)
        .map((record, at) => (at === 0 ? plain(record) : { record, name: nameWithTail(record) })),
    ),
  ];
}

/**
 * A bucket's discs as the games they make, or null when it is not several sheets each listed with its own
 * tracks, two of which share a track's name for different bytes. `files` are the bucket's records with
 * repeats folded, `listed` the records as listed: the only sign of whose track is whose is that a list
 * writes a sheet next to its tracks, all before the next sheet's. Discs whose names do not meet stay in
 * one game, so a set gains a game only for the discs it could not have held.
 */
function discGroups(files: readonly DatRecord[], listed: readonly DatRecord[]): DatRecord[][] | null {
  const isSheet = (record: DatRecord): boolean => SHEET.test(record.romName);
  const folded = (record: DatRecord): DatRecord => files.find((file) => file.romName.toLowerCase() === record.romName.toLowerCase() && sameBytes(file, record))!;
  const sheetFirst = isSheet(listed[0]!);
  if (!sheetFirst && !isSheet(listed[listed.length - 1]!)) return null;
  const discs: DatRecord[][] = [];
  let open = false;
  for (const record of listed) {
    if (!open || (sheetFirst && isSheet(record))) discs.push([]);
    open = sheetFirst || !isSheet(record);
    const disc = discs[discs.length - 1]!;
    const file = folded(record);
    // The same file twice in one disc is one; two files of a name in one disc is a list this cannot read.
    if (disc.includes(file)) continue;
    if (disc.some((held) => held.romName.toLowerCase() === file.romName.toLowerCase())) return null;
    disc.push(file);
  }
  const whole = [...new Map(discs.map((disc) => [gameDigest(disc), disc])).values()];
  if (whole.length < 2 || whole.some((disc) => disc.length < 2)) return null;
  // Tracks must be what the discs share: two sheets of one name beside one image are alternatives.
  const meet = (a: readonly DatRecord[], b: readonly DatRecord[]): boolean => a.some((file) => b.some((other) => other !== file && other.romName.toLowerCase() === file.romName.toLowerCase()));
  if (!whole.some((disc, at) => whole.slice(at + 1).some((other) => meet(disc.filter((file) => !isSheet(file)), other)))) return null;
  // By content, never by the order listed: which discs share the first game decides whose id is kept.
  const games: DatRecord[][][] = [];
  for (const disc of [...whole].sort((a, b) => (gameDigest(a) < gameDigest(b) ? -1 : 1))) {
    const room = games.find((game) => !game.some((held) => meet(held, disc)));
    if (room === undefined) games.push([disc]);
    else room.push(disc);
  }
  // Within a game the discs are as listed (`partOrder`), a file two of them share once.
  return games.map((game) => [...new Set(whole.filter((disc) => game.includes(disc)).flat())]);
}

/** The bytes a one-track cue sheet has beside its image's name: a data track of 2352-byte sectors, with one index line or two. */
const ONE_TRACK_SHEET_BYTES: ReadonlySet<number> = new Set([
  ...["CDI/2352", "MODE1/2352", "MODE2/2352"].flatMap((mode) =>
    [1, 2].map((indexes) => `FILE "" BINARY\r\n  TRACK 01 ${mode}\r\n`.length + indexes * "    INDEX 01 00:00:00\r\n".length),
  ),
]);

/** Whether a cue sheet is as long as one naming `image` would be: all a catalogue tells of a sheet's text. */
function namesImage(sheet: DatRecord, image: string): boolean {
  return sheet.size !== null && ONE_TRACK_SHEET_BYTES.has(sheet.size - image.length);
}

/** Whether two records of one name are the same file: by SHA-1 where both have one, else CRC-32 and size. */
function sameBytes(a: DatRecord, b: DatRecord): boolean {
  if (a.sha1 !== "" && b.sha1 !== "") return a.sha1.toLowerCase() === b.sha1.toLowerCase();
  return a.crc32.toLowerCase() === b.crc32.toLowerCase() && a.size === b.size;
}

/** `kept` with `other`'s checksums accepted too. */
function withCopy(kept: DatRecord, other: DatRecord): DatRecord {
  const accepted = new Set([other.sha1, ...(kept.altSha1 ?? []), ...(other.altSha1 ?? [])].filter((sha1) => sha1 !== "").map((sha1) => sha1.toLowerCase()));
  accepted.delete(kept.sha1.toLowerCase());
  return accepted.size === 0 ? kept : { ...kept, altSha1: [...accepted].sort() };
}

/** What orders a name's versions: the digest `gameDigest` orders games by, so the plain name and the game's id stay together. */
function contentKey(record: DatRecord): string {
  return gameDigest([record]);
}

/** A file's name with the first eight digits of its checksum (or its size, for a file with none) before the extension. */
function nameWithTail(record: DatRecord): string {
  const tail = (record.sha1 || record.crc32).slice(0, 8).toLowerCase() || String(record.size ?? 0);
  const name = record.romName;
  const dot = name.lastIndexOf(".");
  const cut = dot > Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1 ? dot : name.length;
  return `${name.slice(0, cut)} [${tail}]${name.slice(cut)}`;
}

/** The game its files make. */
function gameOf(files: readonly NamedFile[]): StoredGame {
  const first = files[0]!.record;
  const title = baseName(first.gameName).trim() || first.romName;
  const { region, revision } = parseQualifiers(first.gameName);
  // Every record in a bucket shares a set, so the first one's parent is the group's. Kept only
  // when the DAT published one, so a No-Intro record does not gain a field of empty string.
  const cloneOf = first.cloneOf ?? "";
  const setName = first.setName ?? "";
  // The group's quality marker comes from its first part, which is the file the resolver serves.
  const status = first.status;
  // Optional keys are assigned rather than spread in: the same keys in the same order, without a
  // throwaway object per game and per part.
  // Filled by the caller, which is the only place that knows the platform.
  const game: StoredGame = { id: 0, title } as StoredGame;
  if (cloneOf !== "") game.cloneOf = cloneOf;
  if (setName !== "") game.setName = setName;
  if (status !== "") game.status = status;
  game.parts = files.map(({ record, name }) => {
    const part: StoredPart = {
      rom: name,
      size: record.size,
      sha1: record.sha1,
      crc32: record.crc32,
      region,
      revision,
    };
    if (record.status !== "") part.status = record.status;
    if (record.altSha1 !== undefined && record.altSha1.length > 0) part.altSha1 = record.altSha1;
    return part;
  });
  return game;
}

export interface IngestOptions {
  /** Downloads into the host's blob cache and reads back by range. */
  blobs: BlobStore;
  /**
   * The built catalogue to adopt each platform from before reading its sources (ADR-0076): the host
   * that downloads it and the release's base URL (`prebuiltBase`). Absent for the import that builds
   * it, which reads the sources.
   */
  prebuilt?: { host: Host; base: string };
  store: IndexStore;
  kv: KvService;
  /** Called after each platform so a caller can log or stream progress. */
  onStep?: (step: IngestStep) => void;
  /**
   * How many JSON members of a Hasheous dump one call may read.
   *
   * 0 (the default) reads the whole dump, which is what tests and small dumps want. A scheduled
   * slice sets a number so the read can be abandoned and resumed: see `readDump`.
   */
  membersPerSlice?: number;
  /**
   * How long this call may spend, in milliseconds, when the caller knows.
   *
   * **A fixed slice target is a bug, not a tuning choice.** `SLICE_TARGET_MS` assumed every
   * caller had the promoted `/ether/job/` deadline; measured on a real install, the same route
   * reached through a frontend adapter (`/romm/ether/job/build-catalogue`) has the *adapter's*
   * 30 s budget instead, so every slice sized for three minutes was killed mid-read, counted as
   * a failure, and after ten of them the host disabled the plugin outright — a whole library
   * gone because a slice was sized against a deadline that did not apply.
   */
  budgetMs?: number;
  /**
   * What the whole call has, when it is more than a slice: a converting step cannot be split, so
   * it is allowed to start when it fits this rather than `budgetMs`. Absent means `budgetMs`.
   *
   * Two numbers, because capping a build's slices at 20 s (so it never holds an instance for long)
   * also capped its conversions, and a dump whose conversion needed 26 s was then left "for a build
   * with a longer deadline" by the build itself, every call, measured live on 3DO.
   */
  callBudgetMs?: number;
  /** Asked to hold the long-work lease for this long before an unsplittable step starts. */
  keepAlive?: (forMs: number) => Promise<void>;
  /**
   * Whether an archive.org account can sign this import's En-ROMs fetches (`enroms.ts`): an install's
   * saved account (`accountConfigured`), the catalogue build's keys. Absent or false, a platform is
   * built without En-ROMs and the log says why, since archive.org serves none of it anonymously.
   */
  signedIn?: () => Promise<boolean>;
  /**
   * Every En-ROMs DAT must be read once an account can: one that is not fails the platform instead of
   * leaving itself out. For the catalogue build, whose platforms an install adopts as they are.
   */
  enRomsRequired?: boolean;
  /**
   * The platform's RetroAchievements patches (`rapatches.ts`, ADR-0101), read by the catalogue build;
   * each whose base the platform lists becomes a game of its own. Absent (an install), none are added.
   */
  raPatches?: (slug: string) => readonly RaPatch[];
  /**
   * The platform's Romhacking.net results (`romhacking.ts`, ADR-0105), read by the catalogue build from
   * its scan; each whose base the platform lists becomes a game of its own. Absent (an install), none.
   */
  romhacking?: (slug: string) => readonly RhdnPatch[];
  /**
   * The kind of release some of the platform's dumped files are, by SHA-1, where their own record does not say (ADR-0125):
   * judged by the catalogue build, which has the whole dump. Absent (an install), each record's own word stands.
   */
  judgedKinds?: (slug: string) => ReadonlyMap<string, ReleaseKind>;
}

/** A DAT read beside a platform's own: a pinned further source, or En-ROMs' zipped one. */
interface DatSource {
  url: string;
  format: "xml" | "dat";
  /** A ZIP holding one `.dat`, read through the host's archive API (the guest has no inflater). */
  zipped?: boolean;
  /** Keep only the files the platform plays, even for a game with none (`playedForms`' strict mode). */
  onlyPlayed?: boolean;
  /**
   * Read each `<disk>` as a game of one CHD (`DatParseOptions.disks`), and keep every file whatever its
   * form, for the caller to choose a game's files (`enRomsDiscGames`) and join each to its pinned one.
   */
  disks?: boolean;
}

export class Ingest {
  private readonly options: IngestOptions;

  constructor(options: IngestOptions) {
    this.options = options;
  }

  /**
   * The platform from the built catalogue (ADR-0076), or null when it cannot be had: the import then
   * reads the sources itself, and says why in the log.
   */
  private async adopt(slug: string): Promise<PlatformMeta | null> {
    const prebuilt = this.options.prebuilt;
    if (prebuilt === undefined) return null;
    try {
      const meta = await adoptPrebuilt(prebuilt.host, this.options.store, prebuilt.base, INGEST_FORMAT, slug);
      console.log(`[prebuilt] ${slug}: ${meta.games} games from the built catalogue (${meta.builtAt})`);
      return meta;
    } catch (caught) {
      console.log(`[prebuilt] ${slug}: building it here; the built catalogue could not be used (${caught instanceof Error ? caught.message : String(caught)})`);
      return null;
    }
  }

  /** PlayStation 3's PSN games in a dump's signatures (`psn.ts`), or none when the catalogue cannot be read. */
  // @full-only
  private async psnRecords(signatures: readonly RomSignature[]): Promise<DatRecord[]> {
    try {
      const rows = parseCatalogue(await this.npsCatalogue(PS3_CATALOGUE));
      let addOns: ReturnType<typeof parseCatalogue> = [];
      try {
        addOns = parseCatalogue(await this.npsCatalogue(PS3_ADD_ONS));
      } catch (caught) {
        console.log(`[ingest] ${PSN_PLATFORM}: trials listed as they are; NoPayStation's add-ons could not be read (${caught instanceof Error ? caught.message : String(caught)})`);
      }
      const games = psnGames(signatures, rows, addOns);
      const unlocked = new Set(games.filter((record) => /\.rap$/i.test(record.romName)).map((record) => record.gameName)).size;
      console.log(`[ingest] ${PSN_PLATFORM}: ${grouped(new Set(games.map((record) => record.gameName)).size)} PSN games from NoPayStation's catalogue, ${grouped(unlocked)} with a licence`);
      return games;
    } catch (caught) {
      console.log(`[ingest] ${PSN_PLATFORM}: no PSN games; NoPayStation's catalogue could not be read (${caught instanceof Error ? caught.message : String(caught)})`);
      return [];
    }
  }

  /**
   * The platform's En-ROMs fan translations (`enroms.ts`), or null when it has none or they cannot be
   * read. `"no account"` when it has some and no archive.org account could sign their fetch: archive.org
   * serves none of En-ROMs anonymously, so the platform is built without them, the log says why, and
   * its metadata says so (`PlatformMeta.withoutEnRoms`) for the import to run again once an account is
   * saved. A platform may have several DATs (MSX, MSX2, MSX Turbo-R), and one that fails leaves only
   * itself out, like a further source.
   */
  private async enRomsRecords(platform: PinnedSource): Promise<DatRecord[] | null | "no account"> {
    const entries = enRomsOf(platform.slug);
    if (entries.length === 0) return null;
    if (!(await this.options.signedIn?.())) {
      console.log(`[merge] ${platform.slug}: built without En-ROMs' fan translations; reading them needs an archive.org account`);
      return "no account";
    }
    const records: DatRecord[] = [];
    let readAny = false;
    for (const entry of entries) {
      const read: DatRecord[] = [];
      try {
        // Only the files the platform plays: a DAT also lists a "Docs" entry of the patches' readmes
        // (342 on the Super Famicom DAT of 25-07-2024), and forms the platform does not take (Satellaview `.bs`).
        await this.readDat(platform, read, () => undefined, { url: enRomsDatUrl(entry), format: "dat", zipped: true, onlyPlayed: true, disks: entry.layout === "discs" });
        readAny = true;
        // **A disc platform's games are its pinned files** (`enroms-disc-files.ts`): a CHD the DAT names
        // only by its header's SHA-1 takes its file's size and checksums, and a file the collection does
        // not hold, or holds with other checksums, is left out with every other file and disc of its game.
        // A game's files are the ones the pinning chose (`enRomsDiscGames`), the launched one first.
        if (entry.layout === "discs") {
          const game = (record: DatRecord) => record.gameName.replace(/\s*\(Disc \d+\)/i, "");
          const joined = enRomsDiscGames(entry, read).map((record) => [record, pinnedDiscRecord(entry, record)] as const);
          const short = new Set(joined.filter(([, pinned]) => pinned === null).map(([record]) => game(record)));
          const pinned = joined.flatMap(([record, file]) => (file === null || short.has(game(record)) ? [] : [file]));
          if (pinned.length < joined.length) console.log(`[merge] ${platform.slug}: ${joined.length - pinned.length} of En-ROMs' ${joined.length} files are not pinned in its collection, or belong to a game with one that is not, left out`);
          read.length = 0;
          appendAll(read, pinned);
        }
        // **Every En-ROMs game is a fan translation**, whatever its name says: some carry no `[T-En`
        // tag (a "Woolsey Uncensored Edition"), so the "Fan translations" choice governs them all.
        for (const record of read) {
          record.kind = asTranslation(record.kind ?? null);
          records.push(record);
        }
      } catch (caught) {
        const why = `En-ROMs' ${entry.dat} was not read (${caught instanceof Error ? caught.message : String(caught)})`;
        if (this.options.enRomsRequired === true) throw new Error(why);
        console.log(`[merge] ${platform.slug}: ${why}`);
      }
    }
    return readAny ? records : null;
  }

  /** One NoPayStation catalogue's text, through the blob cache. */
  private async npsCatalogue(name: string): Promise<string> {
    const file = await this.options.blobs.text(CATALOGUE_URL.replace("{name}", name), `nopaystation-${name}.tsv`);
    let body = "";
    for await (const chunk of file.text()) body += chunk;
    return body;
  }
  // @end-full

  async status(): Promise<IngestStatus> {
    const raw = await Promise.resolve(this.options.kv.get(PROGRESS_KEY));
    return raw ? (JSON.parse(raw) as IngestStatus) : emptyStatus();
  }

  /**
   * One platform's progress, from its own record when it has one.
   *
   * The shared record can briefly miss an entry when two platforms finish together (see `platform`),
   * so a caller deciding whether a platform still needs work asks here.
   */
  async platformProgress(slug: string): Promise<PlatformProgress | undefined> {
    return (await this.ownProgress(slug)) ?? (await this.status()).platforms[slug];
  }

  private async ownProgress(slug: string): Promise<PlatformProgress | undefined> {
    const raw = await Promise.resolve(this.options.kv.get(platformProgressKey(slug)));
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as PlatformProgress;
      return typeof parsed.state === "string" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Ingest one named platform, whatever the plan says about the others.
   *
   * Used by the step loop, by a setup step that adds one console, and by tests
   * that should not depend on the alphabetical order of the pin.
   */
  async platform(slug: string): Promise<IngestStep> {
    const spec = PINNED_PLATFORMS.find((platform) => platform.slug === slug);
    if (!spec) throw new Error(`no pinned source for ${slug}`);

    const status = await this.status();
    // A previous call cut off without finishing leaves `running` set. The
    // platform it was on is still pending, so carrying on loses nothing.
    status.running = true;
    status.startedAt = status.startedAt || new Date().toISOString();
    const result = await this.ingestPlatform(spec, status);
    const entry = status.platforms[slug];
    // **This platform's own record first, then the shared one (ADR-0022).** Another platform may be
    // importing in another instance, and the shared record read above is minutes old by now: writing
    // it back as it stands would erase whatever that platform recorded meanwhile. The per-platform
    // key is written by this platform alone, and the shared record is rebuilt from a fresh read with
    // every per-platform key laid over it, so an entry another writer lost is restored here too.
    if (entry !== undefined && result.state !== "partial") {
      await Promise.resolve(this.options.kv.put(platformProgressKey(slug), JSON.stringify(entry)));
    }
    //
    // **Then look again.** Two platforms merging at once can still each write a copy that lacks the
    // other, if each read the other's key before it was written. So after writing, the record is read
    // back with every key and written again while it disagrees. Whichever write lands last, its
    // writer's look comes after every key was written, so the record it leaves holds them all.
    let merged = status;
    for (let round = 0; round < 4; round += 1) {
      const fresh = await this.status();
      let differs = false;
      for (const pinned of PINNED_PLATFORMS) {
        const own = pinned.slug === slug && result.state !== "partial" ? entry : await this.ownProgress(pinned.slug);
        if (own === undefined || JSON.stringify(fresh.platforms[pinned.slug]) === JSON.stringify(own)) continue;
        fresh.platforms[pinned.slug] = own;
        differs = true;
      }
      merged = fresh;
      if (round > 0 && !differs) break;
      merged.startedAt = merged.startedAt || status.startedAt;
      merged.running = false;
      merged.updatedAt = new Date().toISOString();
      this.recount(merged);
      await Promise.resolve(this.options.kv.put(PROGRESS_KEY, JSON.stringify(merged)));
    }
    const step: IngestStep = { ...result, remaining: this.remaining(merged) };
    this.options.onStep?.(step);
    return step;
  }

  private remaining(status: IngestStatus): number {
    // `partial` counts as remaining: the platform is not in the catalogue yet.
    return PINNED_PLATFORMS.filter((platform) => {
      const state = status.platforms[platform.slug]?.state ?? "pending";
      return state === "pending" || state === "partial";
    }).length;
  }

  private recount(status: IngestStatus): void {
    status.done = 0;
    status.games = 0;
    status.records = 0;
    for (const progress of Object.values(status.platforms)) {
      // `done` means "no longer waiting", so a partial dump is not done.
      if (progress.state !== "pending" && progress.state !== "partial") status.done += 1;
      if (progress.state === "ingested") {
        status.games += progress.games ?? 0;
        status.records += progress.records ?? 0;
      }
    }
    status.total = PINNED_PLATFORMS.length;
  }

  /**
   * Ingest one platform, recording why when it cannot be read.
   *
   * Everything here is written through to KV in `step`, so an exception leaves
   * the platform `pending` and the next call tries again. A parse failure is
   * recorded as `failed` with the reason instead — retrying a malformed file
   * forever is not progress.
   */
  private async ingestPlatform(
    platform: PinnedSource,
    status: IngestStatus,
  ): Promise<Omit<IngestStep, "remaining">> {
    // @full-only
    if (platform.url === null || platform.format === "none") {
    // @end-full
    // @marketplace const adopted = await this.adopt(platform.slug);
    // @marketplace if (adopted === null && (platform.url === null || platform.format === "none")) {
      status.platforms[platform.slug] = {
        state: "unavailable",
        detail: platform.reason ?? "no game list exists for this platform",
        at: new Date().toISOString(),
      };
      return { slug: platform.slug, state: "unavailable", games: 0, records: 0, detail: status.platforms[platform.slug]!.detail };
    }
    // @full-only
    const adopted = await this.adopt(platform.slug);
    // @end-full
    if (adopted !== null) {
      status.platforms[platform.slug] = { state: "ingested", records: adopted.records, games: adopted.games, at: new Date().toISOString() };
      return { slug: platform.slug, state: "ingested", games: adopted.games, records: adopted.records };
    }
    const records: DatRecord[] = [];
    let rejected = 0;
    try {
      const parsed =
        platform.format === "zip"
          ? await this.readDump(platform, records)
          : await this.readDat(platform, records, (count) => {
              rejected += count;
            });

      if ("partial" in parsed) {
        // The dump is not finished, so nothing may be written: a half-read platform published as
        // `ingested` would lose the rest of its games until the source changed.
        return { slug: platform.slug, state: "partial", games: 0, records: 0, detail: parsed.partial };
      }

      // **Every provider, merged** (`sources/merge.ts`): the dump's unchosen trusted records and each
      // further source pinned for the platform add the games and the good copies the first lacks.
      const providers: ProviderRecords[] = [...((parsed as { others?: ProviderRecords[] }).others ?? [])];
      // A further source that cannot be read is left out of this import, not the platform: the
      // platform's own source is its catalogue, and the next import tries again.
      for (const further of platform.also ?? []) {
        const read: DatRecord[] = [];
        try {
          await this.readDat(platform, read, () => undefined, further);
          providers.push({ authority: further.names, records: read });
        } catch (caught) {
          console.log(`[merge] ${platform.slug}: ${further.url} was not read (${caught instanceof Error ? caught.message : String(caught)})`);
        }
      }
      // @full-only
      const enRoms = await this.enRomsRecords(platform);
      if (Array.isArray(enRoms)) providers.push({ authority: "enroms", records: enRoms });
      // @end-full
      // **Games another platform lists are its own** (`withoutOthers`). Its sources must be read, or the
      // import fails: a platform listed whole would list the other's games twice until the next import.
      if ((platform.except ?? []).length > 0) {
        const others: DatRecord[] = [];
        for (const other of platform.except ?? []) await this.readDat(platform, others, () => undefined, other);
        const own = withoutOthers(records, others);
        records.length = 0;
        appendAll(records, own);
        for (const [at, provider] of providers.entries()) providers[at] = { ...provider, records: withoutOthers(provider.records, others) };
      }
      // **Cartridges only on a cartridge platform** (`cartridgesOnly`).
      if (resolvePlatform(platform.slug)?.media === "cart") {
        const own = cartridgesOnly(records);
        records.length = 0;
        appendAll(records, own);
        for (const [at, provider] of providers.entries()) providers[at] = { ...provider, records: cartridgesOnly(provider.records) };
      }
      // **One form of each file** where the platform reads one file to a game: a merged DAT lists a
      // cartridge's other forms under the game's name, which the dump's conversion already chose between.
      if (ONE_FILE_PER_GAME.has(platform.slug)) {
        const forms = ONE_FILE_PER_GAME.get(platform.slug) ?? resolvePlatform(platform.slug)?.extensions ?? [];
        const own = oneFormPerFile(records, forms);
        records.length = 0;
        appendAll(records, own);
        for (const [at, provider] of providers.entries()) providers[at] = { ...provider, records: oneFormPerFile(provider.records, forms) };
      }
      // **RetroAchievements' patched games** (ADR-0101), once the platform's own files are settled: a
      // patch is a game only when its base is one of them.
      // @full-only
      const patches = this.options.raPatches?.(platform.slug) ?? [];
      if (patches.length > 0) {
        const patched = raPatchRecords(patches, [...records, ...providers.flatMap((provider) => provider.records)]);
        if (patched.length > 0) providers.push({ authority: "rapatches", records: patched });
        console.log(`[ingest] ${platform.slug}: ${grouped(patched.length)} of ${grouped(patches.length)} RetroAchievements patches have their base here`);
      }
      // **Romhacking.net's patched games** (ADR-0105), the same way: a result the scan made is a game
      // only when its base is a plain game here, and only once (RetroAchievements' may be the same file).
      const results = this.options.romhacking?.(platform.slug) ?? [];
      if (results.length > 0) {
        const patched = rhdnRecords(results, [...records, ...providers.flatMap((provider) => provider.records)]);
        if (patched.length > 0) providers.push({ authority: "romhacking", records: patched });
        console.log(`[ingest] ${platform.slug}: ${grouped(patched.length)} of ${grouped(results.length)} Romhacking.net patched games have their base here`);
      }
      // @end-full
      // **Each kind of release on its own** (ADR-0076). Every kind is imported, and each game carries
      // its kind for the publish to filter by the owner's choice. A kind is merged, folded and grouped
      // apart from the others, so a hack or a bad dump never names, joins or replaces a plain game:
      // the games of any choice of kinds are the games an import of only those kinds would make.
      const { games, records: kept, report, firstGroup, accountOnly } = byKind(platform.names ?? "nointro", records, providers, { forms: floppyForms(platform.slug) });
      records.length = 0;
      appendAll(records, kept);
      const header = mergedHeader(parsed.name, report);

      // Ids are global across platforms, so ids other platforms hold are off limits (`assignIds`).
      // The shared index record is repaired first, so a platform it lost still has its ids reserved.
      const pinnedSlugs = PINNED_PLATFORMS.map((entry) => entry.slug);
      /** Which revision of every other platform was visible when the reserved ids were read. */
      const visible = (metas: readonly PlatformMeta[]): Map<string, string> =>
        new Map(metas.filter((other) => other.slug !== platform.slug).map((other) => [other.slug, other.builtAt]));
      let seen = visible(await this.options.store.reconcile(pinnedSlugs));
      const subjects = games.map((game) => ({ title: game.title, digest: gameDigest(game.parts) }));
      let ids = assignGrouped(platform.slug, subjects, firstGroup, await this.options.store.idsHeldElsewhere(platform.slug));
      games.forEach((game, index) => {
        game.id = ids[index] ?? 0;
      });
      // **Packed in the order the games are stored, not the order the DAT listed them.** A packed
      // record id is resolved through the roster (`IndexStore.recordGame`), which numbers records
      // game by game, part by part. `groupGames` reorders — a set's records are brought together
      // and discs sorted by number — so packing `records` as parsed made a hash answer with a
      // neighbouring game's file whenever a DAT listed a set out of order.
      //
      // A record with no SHA-1 still has a CRC32 and belongs in that table.
      const packed = packRecords(
        games.flatMap((game) =>
          game.parts.map((part) => ({ sha1: part.sha1 || "", crc32: part.crc32, size: part.size })),
        ),
      );
      const url = platform.url;
      const write = (): Promise<PlatformMeta> => this.options.store.writePlatform(
        {
          slug: platform.slug,
          label: platform.label,
          format: INGEST_FORMAT,
          games: games.length,
          records: records.length,
          source: {
            url,
            authority: platform.authority,
            license: platform.license,
            header,
            ...(pinnedSignature(platform.slug) !== "" ? { signature: pinnedSignature(platform.slug) } : {}),
          },
          rejected,
          // Ids read when written: a clash below gives the games new ones.
          ...(accountOnly.size > 0 ? { accountOnly: games.filter((game) => accountOnly.has(game)).map((game) => game.id) } : {}),
          // @full-only
          ...(enRoms === "no account" ? { withoutEnRoms: true } : {}),
          // @end-full
        },
        packed.sha1,
        packed.crc32,
        games,
        games.map((game) => game.id),
      );
      let meta = await write();
      // **Another platform may have written its ids while these were chosen (ADR-0022).** Ids are
      // global, and two imports running at once each reserved only what the other held *before*.
      // A platform whose revision was not visible when the ids were reserved is checked against; on a
      // clash this platform takes new ids and writes again. Compared by visibility, not by time: a
      // platform stamps `builtAt` before its meta lands, so a time test let both sides miss the
      // other (seen in this test suite). Of two clashing imports, the later writer's look sees the
      // earlier's meta, which it did not see before, so at least one moves. Bounded: a clash is a
      // chance 31-bit collision, and three rounds of them in a row means something else is wrong.
      for (let round = 0; round < 3; round += 1) {
        const now = await this.options.store.reconcile(pinnedSlugs);
        if (!now.some((other) => other.slug !== platform.slug && seen.get(other.slug) !== other.builtAt)) break;
        seen = visible(now);
        const held = await this.options.store.idsHeldElsewhere(platform.slug);
        if (!ids.some((id) => held.has(id))) break;
        ids = assignGrouped(platform.slug, subjects, firstGroup, held);
        games.forEach((game, index) => {
          game.id = ids[index] ?? 0;
        });
        meta = await write();
      }

      // **Now the dump's resume point can go.** Everything the dump collected is in the index.
      // Doing this after `writePlatform` is what makes a failed write retry the assembly instead of
      // the whole 5,760-member read.
      //
      // **The pile it read is kept, not dropped** (ADR-0021): a later import of the same bytes —
      // an `INGEST_FORMAT` bump, which re-imports every platform — converts it again instead of
      // reading every member a second time.
      const dump = parsed as { chunks?: readonly string[]; kept?: KeptRead };
      if (dump.kept !== undefined && dump.chunks !== undefined) {
        await this.keepRead(platform.slug, dump.kept, dump.chunks);
      }
      if (dump.chunks !== undefined) {
        await this.clearCursor(platform.slug, dump.chunks);
      }
      // **The dump itself goes now** (Ether v0.3.17, ADR-0030): up to 173 MB, read to the end and
      // converted, and the next import downloads it again anyway to see the bytes served now. Not
      // before this point: a conversion deferred for time re-lists it on the next tick. The kept
      // read names it only as a content hash, which is never opened.
      if (dump.kept !== undefined) {
        await this.options.blobs.discard([dump.kept.dump], "dumps read by an import", [dumpCursorKey(platform.slug)]);
      }

      const lost = dump.kept !== undefined && dump.kept.unreadable > 0 ? unreadableNote(dump.kept) : undefined;
      if (lost !== undefined) console.log(`[dump] ${platform.slug}: ${lost.reason}`);
      status.platforms[platform.slug] = {
        state: "ingested",
        records: meta.records,
        games: meta.games,
        rejected,
        detail: header,
        ...(lost !== undefined ? { unreadable: lost.count, unreadableReason: lost.reason } : {}),
        at: new Date().toISOString(),
      };
      return {
        slug: platform.slug,
        state: "ingested",
        games: meta.games,
        records: meta.records,
        ...(lost !== undefined ? { detail: lost.reason } : {}),
      };
    } catch (caught) {
      const detail =
        caught instanceof DatFormatError
          ? caught.message
          : caught instanceof Error
            ? caught.message
            : String(caught);
      status.platforms[platform.slug] = {
        state: "failed",
        detail,
        at: new Date().toISOString(),
      };
      return { slug: platform.slug, state: "failed", games: 0, records: 0, detail };
    }
  }

  /**
   * A DAT, parsed as it streams in.
   *
   * Records the DAT itself marks as bad are counted and dropped rather than
   * stored: the parse still succeeded, and the platform should say so.
   */
  private async readDat(
    platform: PinnedSource,
    records: DatRecord[],
    onRejected: (count: number) => void,
    further?: DatSource,
  ): Promise<{ name: string }> {
    const url = further?.url ?? platform.url!;
    const format = further?.format ?? platform.format;
    const name = `${platform.slug}${further !== undefined ? "-also" : ""}${extensionOf(url)}`;
    let blob: string;
    let text: AsyncIterable<string>;
    if (further?.zipped === true) {
      const archive = await this.options.blobs.archive(url, name);
      blob = archive.blob;
      const dats = archive.members.filter((member) => /\.dat$/i.test(member.name));
      if (dats.length !== 1) {
        await this.options.blobs.discard([blob], "DATs read by an import");
        throw new DatFormatError(`the ZIP holds ${dats.length} .dat files, not one`);
      }
      text = archive.text(dats[0]!);
    } else {
      const source = await this.options.blobs.text(url, name);
      blob = source.blob;
      text = source.text();
    }
    const read: DatRecord[] = [];
    // **An item of sets is named by its DAT** (`titles`, arcade: ADR-0099), read before the file list.
    // @full-only
    let titles: Map<string, SetTitle> | null = null;
    if (further === undefined && format === "files" && platform.titles !== undefined) {
      try {
        const named = await this.options.blobs.text(platform.titles.url, `${platform.slug}-titles${extensionOf(platform.titles.url)}`);
        try {
          titles = await readSetTitles(named.text());
        } finally {
          await this.options.blobs.discard([named.blob], "DATs read by an import");
        }
      } catch (caught) {
        await this.options.blobs.discard([blob], "DATs read by an import");
        throw caught;
      }
      if (titles.size === 0) {
        await this.options.blobs.discard([blob], "DATs read by an import");
        throw new DatFormatError(`${platform.titles.url} names no set`);
      }
    }
    // **Another item's copies of the same sets** (`alternates`), each a further good copy of a game that
    // uses a BIOS (`itemSetRecord`). One that cannot be read leaves the games without them.
    let alternates = new Map<string, string>();
    if (titles !== null && platform.alternates !== undefined) {
      const { url, prefix } = platform.alternates;
      try {
        const other = await this.options.blobs.text(url, `${platform.slug}-alternates${extensionOf(url)}`);
        try {
          const listed: DatRecord[] = [];
          await parseDat(other.text(), { onRecord: (record) => listed.push(record) }, platform.label);
          alternates = alternateZips(listed, prefix);
        } finally {
          await this.options.blobs.discard([other.blob], "DATs read by an import");
        }
      } catch (caught) {
        console.log(`[ingest] ${platform.slug}: ${url} not read, so no alternate copies: ${caught instanceof Error ? caught.message : String(caught)}`);
      }
    }
    // @end-full
    let parse;
    try {
      parse = await parseDat(
        text,
        {
          onRecord: (listed) => {
            // **An archive.org file list names every file of an item** (`item-files.ts`): only the ZIPs
            // under the pinned folder are games, each named after its file.
            // @full-only
            const record =
              format !== "files" ? listed : titles !== null ? itemSetRecord(listed, platform.prefix ?? "", titles, alternates) : itemFileRecord(listed, platform.prefix ?? "");
            if (record === null) return;
            // @end-full
            // @marketplace const record = listed;
            if (!record.acceptable || FLUX_TRACK.test(record.romName)) {
              onRejected(1);
              return;
            }
            // Every kind is kept and marked, but a BIOS file or a program is never a game.
            const kind = releaseKind([record.romName, record.gameName]);
            if (!isKept(kind)) {
              onRejected(1);
              return;
            }
            if (kind !== null) record.kind = kind;
            read.push(record);
          },
          ...(further?.disks === true ? { disks: true } : {}),
        },
        platform.label,
      );
    } finally {
      // Read once, whether or not it parsed: the next import downloads it again (ADR-0030).
      await this.options.blobs.discard([blob], "DATs read by an import");
    }
    appendAll(records, format === "dat" && further?.disks !== true ? playedForms(read, resolvePlatform(platform.slug)?.extensions ?? [], { strict: further?.onlyPlayed === true }) : read);
    return { name: parse.header.name };
  }

  /**
   * How long this slice aims to fill: the shorter of the target and what the call actually has.
   *
   * Half the budget is left for the write, the publish that follows and the reply, because a
   * slice that fills its deadline exactly is a slice that gets killed before it can record
   * where it got to — and a cursor that never lands is a dump that restarts for ever.
   */
  private sliceTarget(): number {
    const budget = this.options.budgetMs ?? 0;
    if (budget <= 0) return SLICE_TARGET_MS;
    return Math.max(1_000, Math.min(SLICE_TARGET_MS, Math.floor(budget / 2)));
  }

  /**
   * How many members to read in this call: enough to fill {@link sliceTarget} at the **measured** cost
   * per member, never more than the caller's number. A constant went stale: 600 was sized from 1.48 ms a
   * member measured locally, the guest took 0.86 s, and one slice ran 516 s.
   */
  private sliceSize(cursor: DumpCursor | null, remaining: number, seedMs?: number): number {
    const configured = this.options.membersPerSlice ?? 0;
    if (configured <= 0) return 0; // "read the whole thing", for the small-fixture callers.
    const target = this.sliceTarget();

    // **The first slice has no measurement, and it is the one most likely to overrun.** Returning
    // the caller's number unbounded there means a 600-member slice is used against a budget that
    // only fits a fraction of it — exactly the case that got the plugin disabled. A pessimistic
    // per-member cost stands in until there is a real one: measured locally at 1.48 ms/member and
    // roughly ten times that through a guest round trip, so 20 ms is conservative on purpose.
    // **A re-read starts from the last read's measured cost**, when one was kept (`seedMs`): the guess
    // is a fifth of what NES measured (86 ms a member), so its first slice after a re-read ran 43 s.
    const measured = cursor?.msPerMember ?? seedMs ?? FIRST_SLICE_MS_PER_MEMBER;
    if (measured <= 0) return Math.min(configured, remaining);

    const wanted = Math.floor(target / measured);
    return Math.max(1, Math.min(wanted, configured, SLICE_MAX_MEMBERS, remaining));
  }

  /**
   * Blend a new measurement into the running cost, so one slow member cannot swing the slice.
   *
   * A quarter of the new figure: enough to correct within a few slices, little enough that a
   * single slow host call does not shrink the next slice to one member.
   */
  private updateCost(previous: number | undefined, members: number, elapsed: number): number {
    if (members <= 0) return previous ?? 0;
    const observed = elapsed / members;
    if (previous === undefined || previous <= 0) return observed;
    return previous * 0.75 + observed * 0.25;
  }

  /**
   * The dump's archive, reusing the cached download when this is a resumed read.
   *
   * `fetchToCache` always performs the GET (see `BlobStore.reopen`), so a resumed slice
   * that went through `archive()` paid for the whole download again.
   *
   * Measured, and deliberately recorded because it contradicts the obvious guess:
   * reusing the blob moved a 600-member slice from 533 s to 516 s. The download is not
   * the cost. **Every `archive.open` re-sniffs and re-lists the entire archive**
   * (`internal/plugins/host_data.go`: `openDataArchive` runs before the member is
   * opened), so reading n members from an m-member archive costs n × O(m) — quadratic in
   * the archive, and untouchable from this side of the host boundary. The only levers
   * here are the member count per slice and asking upstream for a batch read.
   *
   * The blob ref is not a promise: the namespace has a quota and may evict it between
   * slices. Any failure here falls back to a fresh download rather than failing the
   * platform, because paying twice is much better than a dump that never finishes.
   */
  private async openDump(
    url: string,
    name: string,
    cursor: DumpCursor | null,
  ): Promise<CachedArchive> {
    if (cursor?.blob && cursor.size !== undefined && cursor.nextMember > 0) {
      try {
        return await this.options.blobs.reopen(cursor.blob, cursor.size, url);
      } catch {
        // Evicted, or the ref no longer resolves. Fall through and fetch.
      }
    }
    return this.options.blobs.archive(url, name);
  }

  /**
   * A Hasheous dump: one JSON member per game, converted to DAT records.
   *
   * Every member costs a host call, because `archive.open` reads one member at a
   * time — so the member count, not the byte count, is what a platform's ingest
   * cost scales with. A bad member is skipped rather than failing the platform:
   * one truncated JSON file in a dump of thousands should not lose the other
   * thousands.
   */
  private async readDump(
    platform: PinnedSource,
    records: DatRecord[],
  ): Promise<{ name: string; chunks?: readonly string[]; kept?: KeptRead; others?: ProviderRecords[] } | { partial: string }> {
    const url = platform.url!;
    const name = `${platform.slug}.zip`;
    let cursor = await this.readCursor(platform.slug);
    const archive = await this.openDump(url, name, cursor);
    const members = archive.members.filter((member) => member.name.toLowerCase().endsWith(".json"));

    // **A fresh import of bytes already read starts at the end of the read** (ADR-0021). The
    // download above always happens, so the dump's content hash (its cache ref, `blob:<sha256>`)
    // is current; when it and the read format match the read an earlier import kept, its pile is
    // this dump's signatures exactly, and the members need not be read again. The cursor written
    // here is an ordinary finished read, so everything below — the conversion estimate, a deferral,
    // a retry after a failed write — behaves as it does after reading the last member.
    let convertMs: number | undefined;
    /** What reading a member of this dump cost last time, for a re-read's first slice. */
    let seedMs: number | undefined;
    if (cursor === null) {
      const reused = await this.reuseKeptRead(platform.slug, archive.blob, archive.size, members.length);
      if (reused !== null && "cursor" in reused) {
        cursor = reused.cursor;
        convertMs = reused.convertMs;
        await this.writeCursor(platform.slug, cursor);
      } else if (reused !== null) {
        seedMs = reused.measuredMs;
      }
    } else {
      convertMs = cursor.convertMs;
    }

    // **This is the only ingest that cannot be interrupted**, so it carries its own resume point.
    // `archive.open` reads one member per host call, and a Hasheous dump is a few thousand members
    // — measured on a real install, the 3DS dump (5,760 members) ran three minutes past a
    // four-minute slice and had to be abandoned mid-platform. A slice reads `membersPerSlice`
    // members, appends the signatures it found to a chunk in the blob cache, and the next call continues.
    const start = cursor?.nextMember ?? 0;
    const perSlice = this.sliceSize(cursor, members.length - start, seedMs);
    const end = perSlice > 0 ? Math.min(start + perSlice, members.length) : members.length;

    const chunk: RomSignature[] = [];
    let unreadable = cursor?.unreadable ?? 0;
    const readStarted = Date.now();

    const slice = members.slice(start, end);
    // **Batched.** `archive.read` (our #552) takes many members per call, which is the difference between a dump taking hours and
    // taking minutes: `archive.open` pays a host crossing plus a cache ownership check and a
    // directory lookup per member, and these members average 37 KiB. A member bigger than the read
    // ceiling is read chunked by `bytesMany`'s own fallback, so a 74 MiB XML member does not fail
    // the slice.
    let fetched: Map<number, Uint8Array> | null = null;
    const readStartedAt = Date.now();
    try {
      fetched = await archive.bytesMany(slice);
    } catch (caught) {
      // **Said out loud, not swallowed.** A batch that fails and silently falls back produces a
      // correct catalogue at many times the cost, which is indistinguishable from a slow host.
      // Measured: a wrong result-envelope dereference threw on every batch and this fallback hid
      // it behind 1,006 ms per member.
      console.log(
        `[dump] ${platform.slug}: batch read failed, using one-at-a-time ` +
          `(${caught instanceof Error ? caught.message : String(caught)})`,
      );
      fetched = null;
    }

    const readMs = Date.now() - readStartedAt;
    const parseStartedAt = Date.now();

    // **Only a member's name and ROM lists are decoded and parsed** (`signaturesInMember`). The
    // whole ~40 KiB member used to be decoded, parsed and walked, which measured live was half of a
    // slice, for metadata nothing here reads.
    const judged = this.options.judgedKinds?.(platform.slug);
    for (const member of slice) {
      try {
        const bytes = fetched?.get(member.index) ?? (await archive.bytes(member));
        for (const signature of signaturesInMember(bytes)) {
          const kind = judged?.get(signature.sha1);
          if (kind !== undefined && (signature.kind === undefined || DEFAULT_LISTED.has(signature.kind))) signature.kind = kind;
          if (!isKept(signature.kind)) continue;
          // **Only the fields conversion reads.** A stored signature carried md5 and sha256 as
          // well, which nearly doubles every record for values nothing downstream looks at.
          signature.md5 = "";
          signature.sha256 = "";
          chunk.push(signature);
        }
      } catch {
        unreadable += 1;
      }
    }
    const parseMs = Date.now() - parseStartedAt;
    const storeStartedAt = Date.now();

    const chunks = [...(cursor?.chunks ?? [])];
    // Running total, carried in the cursor: re-reading every chunk to measure would cost a
    // read per piece on every slice.
    let chunkBytes = cursor?.chunkBytes ?? 0;
    if (chunk.length > 0) {
      // **Bounded pieces, not one value per slice.** Ether gives a plugin 50 MiB of KV
      // (`KVQuotaBytes`) for everything it stores, and a single 600-member slice of a dump was
      // written as **one 5.6 MB value** — measured on a real install, three of those plus the
      // collection indexes took the plugin to 49 MB and the host answered
      // `plugins: storage quota exceeded`, failing the whole tick.
      //
      // **The pile goes in the blob cache, not KV.** Measured on a real install: the plugin's
      // 50 MB of KV was 51.8 MB committed (`idx` 27.7 MB plus `collections` 12.3 MB), so a
      // dump's signature pile could never fit however it was sliced — three platforms failed
      // with `storage quota exceeded`, and the same exhaustion was making *resolve* fail.
      //
      // Signatures are bytes, not facts, and the cache is a different budget entirely (2 GiB
      // per library via `cache.put`). Refs are content-addressed (`blob:<sha256>`), so a slice
      // that produces an identical piece costs nothing and two dumps share one copy.
      //
      // **Handed to the cache as text** (`BlobStore.putText`), each signature stringified once.
      // The pieces were stringified twice and then encoded to UTF-8 and base64 by guest loops over
      // every byte: measured live on 3DO, ~5.5 s of a 240-member slice that the slice's own timers
      // did not cover, because they stopped before the write.
      const pieces = pileTexts(chunk);
      let written = 0;
      try {
        for (const value of pieces) {
          const ref = await this.options.blobs.putText(`dump-${platform.slug}-${chunks.length}`, value);
          chunks.push(ref);
          written += value.length;
        }
      } catch (caught) {
        // The pile is bytes in a cache, so a failure here is a real host problem rather than a
        // budget this plugin chose. Name it and discard the read, so the dump restarts clean
        // instead of resuming from a pile that is missing a piece.
        await this.clearCursor(platform.slug, chunks);
        throw new HasheousError(
          `could not store this dump's signatures (${caught instanceof Error ? caught.message : String(caught)}); ` +
            "its partial read was discarded so the next attempt starts clean",
        );
      }
      chunkBytes += written;
      // Still bounded, but by what one cache namespace can hold rather than by KV: this is a
      // runaway guard, not a budget the catalogue competes with.
      if (chunkBytes > DUMP_CACHE_BUDGET_BYTES) {
        await this.clearCursor(platform.slug, chunks);
        throw new HasheousError(
          `this dump needs more than ${Math.round(DUMP_CACHE_BUDGET_BYTES / 1024 / 1024)} MB of ` +
            "cached signatures, which is more than this plugin will read through the guest in " +
            "one ingest",
        );
      }
    }

    const storeMs = Date.now() - storeStartedAt;
    const signatureCount = (cursor?.signatures ?? 0) + chunk.length;

    // **Say how the slice was read and what it cost.** A dump's speed is the whole story of a
    // first build, and "batched or not" is invisible from outside: both paths produce the same
    // catalogue. One line per slice is not noisy and it answers the only question worth asking
    // when a platform is slow.
    const elapsed = Date.now() - readStarted;
    const readCount = end - start;
    if (readCount > 0) {
      // **Split, because "slow" is useless.** The read and the parse fail in different ways and
      // are fixed in different places: a slow read is the host or the envelope, a slow parse is
      // this guest's own CPU. One number sent me to the wrong layer twice. The store is timed on
      // its own, because leaving it out of every timer is how 5.5 s a slice went unexplained.
      console.log(
        `[dump] ${platform.slug}: ${readCount} members in ${elapsed} ms ` +
          `(read ${readMs}, parse ${parseMs}, store ${storeMs}, ` +
          `${fetched === null ? "one at a time" : "batched"})`,
      );
    }

    if (end < members.length) {
      await this.writeCursor(platform.slug, {
        nextMember: end,
        chunks,
        unreadable,
        blob: archive.blob,
        size: archive.size,
        chunkBytes,
        signatures: signatureCount,
        msPerMember: this.updateCost(cursor?.msPerMember ?? seedMs, end - start, Date.now() - readStarted),
      });
      return {
        partial:
          `read ${grouped(end)} of ${grouped(members.length)} members; ` +
          "the next slice continues from here",
      };
    }

    // Last slice: assemble the whole dump and convert it exactly as a single pass would, so the
    // catalogue a resumable read produces is byte-identical to the one an uninterrupted read did.
    //
    // **The chunks are deleted only after the conversion succeeds.** They used to be cleared
    // first, which meant a failure in the conversion — or a call killed by its deadline, which
    // is the likeliest way this 5917-member step fails — threw away every signature the read had
    // collected. Measured: 4,773 already-read Nintendo DS members lost that way. Keeping the
    // cursor until the conversion returns also makes this stage retryable rather than restartable:
    // the next call finds `nextMember === members.length` and comes straight back here.
    // **The read is complete, so record that before anything that can fail.** A retry then comes
    // straight back here instead of re-reading the tail: the cursor only ever moved when a slice
    // returned `partial`, so an assembly that failed used to leave it where the previous slice
    // stopped. Measured on a 20-member fixture with two slices: a failed write re-read 10 of 20
    // members, the same ones it had already collected.
    const atEnd: DumpCursor = {
      nextMember: members.length,
      chunks,
      unreadable,
      blob: archive.blob,
      size: archive.size,
      chunkBytes,
      signatures: signatureCount,
      // Falls back to the pessimistic estimate, not to 0. A dump small enough to read in one call
      // has no measurement, and 0 would estimate the conversion at zero seconds — the wrong
      // direction for a guard whose failure mode is a killed call.
      msPerMember: cursor?.msPerMember ?? seedMs ?? FIRST_SLICE_MS_PER_MEMBER,
      ...(convertMs !== undefined ? { convertMs } : {}),
    };
    await this.writeCursor(platform.slug, atEnd);

    // **Converting is the expensive half and it cannot be resumed**, unlike the read. Assembling
    // the 3DS source means re-parsing 5,760 chunks and turning 84,176 signatures into 81,101
    // records — measured ~170 s. A call holding the adapter's 30 s cannot do that, so attempting it
    // only gets the call killed and the platform marked `failed`, which is what made `3ds` look
    // permanently broken.
    //
    // Say so instead of dying, and **keep saying so** until a call with enough budget arrives.
    //
    // Attempting it anyway was tempting — a platform that defers for ever never appears — but a
    // conversion that overruns gets the *call* killed, and ten killed calls make Ether disable the
    // plugin outright, which costs the whole library. A postponement costs nothing: the cursor is
    // already at the end of the read, so the next tick re-lists the archive, re-checks the
    // estimate and returns without reading the pile. The console's Build action runs the job with
    // the manifest's granted deadline, which is where a conversion this large belongs.
    //
    // **Estimated from the pile, not from the read.** It was the read's cost per member times the
    // members, which held only while reading and converting cost about the same per member. Reading
    // is now several times cheaper (ADR-0021) and converting is not, so that product would let a
    // call start a conversion it cannot finish. A pile converted before is estimated by what that
    // took; otherwise by its signature count, never below the old figure.
    const assemblyMs =
      convertMs !== undefined
        ? Math.ceil(convertMs * 1.5)
        : Math.max(
            Math.ceil(atEnd.msPerMember! * members.length),
            signatureCount * CONVERT_MS_PER_SIGNATURE,
          );
    const budgetMs = this.options.callBudgetMs ?? this.options.budgetMs ?? 0;
    if (budgetMs > 0 && assemblyMs > budgetMs * 0.8) {
      return {
        partial:
          `read all ${grouped(members.length)} members; converting them to records needs ` +
          `about ${Math.round(assemblyMs / 1000)} s and this call has ${Math.round(budgetMs / 1000)} s, ` +
          "so it is left for a build with a longer deadline rather than killed half way",
      };
    }

    // Twice the estimate, so a slow conversion does not outlive its lease and let a second long
    // job start beside it.
    await this.options.keepAlive?.(assemblyMs * 2);
    const convertStartedAt = Date.now();
    const signatures: RomSignature[] = [];
    try {
      for (const key of chunks) {
        const raw = utf8Decode(await this.options.blobs.read(key));
        if (raw) appendAll(signatures, JSON.parse(raw) as RomSignature[]);
      }
    } catch (caught) {
      // **The cache may evict a piece, so a missing one means reading again, not failing.** The
      // pile is a copy of what the dump says; the dump is still here, and reading it is slower
      // than converting a pile but much better than a platform marked `failed` for an hour.
      await this.clearCursor(platform.slug, chunks);
      await this.forgetKeptRead(platform.slug);
      return {
        partial:
          `the signatures read from this dump are no longer in the cache ` +
          `(${caught instanceof Error ? caught.message : String(caught)}); it is read again from the start`,
      };
    }

    if (signatures.length === 0) {
      await this.clearCursor(platform.slug, chunks);
      await this.forgetKeptRead(platform.slug);
      throw new HasheousError(
        `the dump has no readable ROM records (${unreadable} unreadable of ${members.length} members)`,
      );
    }

    // A disc platform lists discs: store and title downloads in the dump are left out
    // (`ConvertOptions.disc`).
    const { records: converted, header, others } = convertKinds(signatures, {
      disc: isDiscPlatform(platform.slug),
      notPlayStation: !PLAYSTATION_PLATFORMS.has(platform.slug),
      played: resolvePlatform(platform.slug)?.extensions ?? [],
      forms: floppyForms(platform.slug),
      ...(ONE_FILE_PER_GAME.has(platform.slug)
        ? { extensions: ONE_FILE_PER_GAME.get(platform.slug) ?? resolvePlatform(platform.slug)?.extensions ?? [], oneFilePerGame: true, source: "NoIntros" }
        : pinnedSignature(platform.slug) !== ""
          ? { source: pinnedSignature(platform.slug) }
          : {}),
    });
    // **A loop, not `records.push(...converted)`.** `3ds` converts to 81,101 records and QuickJS
    // refuses a call with more than 65,535 arguments — see `guest-limits.ts`.
    appendAll(records, converted);
    // **PlayStation 3's PSN games** (ADR-0090): the store downloads left out above, those NoPayStation's
    // games catalogue serves, as games of their own. Without the catalogue the discs are listed alone.
    // @full-only
    if (platform.slug === PSN_PLATFORM) appendAll(records, await this.psnRecords(signatures));
    // @end-full
    const kept: KeptRead = {
      readFormat: DUMP_READ_FORMAT,
      dump: archive.blob,
      size: archive.size,
      members: members.length,
      unreadable,
      signatures: signatures.length,
      chunkBytes,
      // Filled by `keepRead`, which writes the list once the platform is in the index.
      pieces: "",
      ...(atEnd.msPerMember !== undefined ? { msPerMember: atEnd.msPerMember } : {}),
      convertMs: Date.now() - convertStartedAt,
    };
    // **The resume point is handed back, not cleared here.** Clearing it at this point meant a
    // failure in anything that follows — grouping, packing, or `writePlatform` hitting the KV
    // quota — sent the platform back to member 0 and re-read all 5,760 members to reach the same
    // place. The caller clears it once the platform is written, so the whole final stage is
    // retryable.
    return { name: header.name, chunks, kept, others };
  }

  /**
   * The finished-read cursor for a dump already read in full, or null when it must be read.
   *
   * Reusable only when the read format matches and the dump's content hash is the one the kept
   * read came from. A ref that is not content-addressed (`blob:` plus a SHA-256) proves nothing
   * about the bytes, so it is never reused. The piece list is a cache blob and can be evicted; a
   * missing list is a read, said once in the log.
   */
  private async reuseKeptRead(
    slug: string,
    dump: string,
    size: number,
    members: number,
  ): Promise<{ cursor: DumpCursor; convertMs?: number } | { measuredMs?: number } | null> {
    const kept = parseKeptRead(await this.options.kv.get(keptReadKey(slug)));
    if (kept === null) return null;
    const why =
      kept.readFormat !== DUMP_READ_FORMAT
        ? `it was read in format ${kept.readFormat}, and this build reads format ${DUMP_READ_FORMAT}`
        : !CONTENT_REF.test(dump) || kept.dump !== dump || kept.size !== size || kept.members !== members
          ? "the dump's bytes have changed since"
          : null;
    let chunks: string[] | null = null;
    let missing = "";
    if (why === null) {
      try {
        const list = JSON.parse(utf8Decode(await this.options.blobs.read(kept.pieces))) as unknown;
        if (Array.isArray(list) && list.every((ref) => typeof ref === "string" && ref.startsWith("blob:"))) {
          chunks = list as string[];
        } else {
          missing = "its list of pieces is not one";
        }
      } catch (caught) {
        missing = `its list of pieces is no longer in the cache (${caught instanceof Error ? caught.message : String(caught)})`;
      }
    }
    if (chunks === null) {
      console.log(`[dump] ${slug}: reading the dump again; the earlier read cannot be reused: ${why ?? missing}`);
      await this.forgetKeptRead(slug);
      // Its measured cost still says how long this dump's members take to read.
      return kept.msPerMember !== undefined && kept.msPerMember > 0 ? { measuredMs: kept.msPerMember } : {};
    }
    console.log(
      `[dump] ${slug}: the dump is unchanged, so its ${grouped(kept.signatures)} signatures ` +
        `from an earlier read are converted again without reading its ${grouped(members)} members`,
    );
    const cursor: DumpCursor = {
      nextMember: members,
      chunks,
      unreadable: kept.unreadable,
      blob: dump,
      size,
      chunkBytes: kept.chunkBytes,
      signatures: kept.signatures,
      ...(kept.msPerMember !== undefined ? { msPerMember: kept.msPerMember } : {}),
      ...(kept.convertMs !== undefined ? { convertMs: kept.convertMs } : {}),
    };
    return { cursor, ...(kept.convertMs !== undefined ? { convertMs: kept.convertMs } : {}) };
  }

  /**
   * Keep a finished read for the next import of the same bytes. Best effort: losing it costs a
   * re-read, never a platform, so a failure here (a full KV, a cache refusing a put) is logged.
   */
  private async keepRead(slug: string, kept: KeptRead, chunks: readonly string[]): Promise<void> {
    try {
      if (chunks.length === 0 || chunks.some((ref) => !ref.startsWith("blob:"))) return;
      const pieces = await this.options.blobs.putText(`dump-${slug}-pieces`, JSON.stringify(chunks));
      await this.options.kv.put(keptReadKey(slug), JSON.stringify({ ...kept, pieces }));
    } catch (caught) {
      console.log(
        `[dump] ${slug}: could not keep this read for the next import ` +
          `(${caught instanceof Error ? caught.message : String(caught)}); a re-import reads the dump again`,
      );
    }
  }

  private async forgetKeptRead(slug: string): Promise<void> {
    try {
      await this.options.kv.delete(keptReadKey(slug));
    } catch {
      // A stale record is checked against the dump's hash and format before any use.
    }
  }

  private async readCursor(slug: string): Promise<DumpCursor | null> {
    const raw = await this.options.kv.get(dumpCursorKey(slug));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<DumpCursor>;
      if (typeof parsed.nextMember !== "number") return null;
      const cursor: DumpCursor = {
        nextMember: parsed.nextMember,
        chunks: Array.isArray(parsed.chunks) ? parsed.chunks.map(String) : [],
        unreadable: typeof parsed.unreadable === "number" ? parsed.unreadable : 0,
      };
      if (typeof parsed.blob === "string" && parsed.blob !== "") cursor.blob = parsed.blob;
      if (typeof parsed.size === "number") cursor.size = parsed.size;
      if (typeof parsed.chunkBytes === "number") cursor.chunkBytes = parsed.chunkBytes;
      if (typeof parsed.msPerMember === "number") cursor.msPerMember = parsed.msPerMember;
      if (typeof parsed.signatures === "number") cursor.signatures = parsed.signatures;
      if (typeof parsed.convertMs === "number") cursor.convertMs = parsed.convertMs;
      return cursor;
    } catch {
      // A corrupt cursor starts over rather than failing the platform for ever.
      return null;
    }
  }

  private async writeCursor(slug: string, cursor: DumpCursor): Promise<void> {
    await this.options.kv.put(dumpCursorKey(slug), JSON.stringify(cursor));
  }

  private async clearCursor(slug: string, _chunks: readonly string[]): Promise<void> {
    // The pieces are content-addressed cache refs, not KV keys: the cache is evictable and shared,
    // so they are simply dropped with the cursor rather than deleted one host call at a time.
    await this.options.kv.delete(dumpCursorKey(slug));
  }
}

/** Where a dump read got to. */
interface DumpCursor {
  /** Index into the filtered `.json` members, not into the archive. */
  nextMember: number;
  /** Cache refs holding the signatures read so far, in order. */
  chunks: string[];
  unreadable: number;
  /**
   * The host cache ref of the dump, once it has been downloaded.
   *
   * Carried so the next slice reads it rather than fetching it again: `fetchToCache`
   * re-downloads unconditionally, and a dump read in ten slices used to pay for the
   * download ten times. Absent until the first download, and the cache may have evicted it.
   */
  blob?: string;
  size?: number;
  /** Bytes of signature chunks stored so far, so the quota guard is one comparison. */
  chunkBytes?: number;
  /**
   * Measured milliseconds per member, so the next slice sizes itself to the host it is on.
   *
   * Absent on a first read, which falls back to the caller's `membersPerSlice`.
   */
  msPerMember?: number;
  /** Signatures in the pile so far, which is what the conversion estimate scales with. */
  signatures?: number;
  /** How long this pile took to convert last time, when it came from a kept read (ADR-0021). */
  convertMs?: number;
}

/** A cache ref that names its bytes: only such a ref proves a dump is the one read before. */
const CONTENT_REF = /^blob:[0-9a-f]{64}$/;

/**
 * How many bytes of cached signatures one dump may pile up.
 *
 * The pile lives in the plugin's **blob cache**, not KV, because KV is 50 MB shared with the
 * catalogue index and three dumps could not be ingested at all when the two competed. The cache
 * is 2 GiB per library, so this is a runaway guard rather than a budget anything else depends on
 * — an order of magnitude above the largest dump measured, not a limit to design around.
 */
export const DUMP_CACHE_BUDGET_BYTES = 256 * 1024 * 1024;

/**
 * How much wall clock one dump slice should aim to fill.
 *
 * A `/ether/job/` call has the granted deadline (hours), but maintenance and the build cap a slice at
 * `MAINTAIN_JOB_BUDGET_MS` and `sliceTarget` takes half of whatever budget a caller passes. Three
 * minutes is the ceiling on that, for a caller that passes no budget: room for the publish that follows and for the guest to answer,
 * with enough margin that a slow member does not push the call past its deadline.
 */
const SLICE_TARGET_MS = 180_000;

/**
 * A hard ceiling on one slice, whatever the measured cost says.
 *
 * Protects against a pathological measurement (a clock jump, or a host that answers instantly
 * from a cache) asking for a slice so large that the reply or the chunk write is the slow part.
 */
const SLICE_MAX_MEMBERS = 2_000;

/**
 * What one dump member is assumed to cost before anything has been measured.
 *
 * Pessimistic on purpose: an over-large first slice is killed by the deadline before it can
 * record a cursor, so it is the failure with no recovery. Measured local cost is 1.48 ms; a
 * guest round trip costs roughly ten times that, and overshooting this only makes the first
 * slice shorter than it needed to be.
 */
const FIRST_SLICE_MS_PER_MEMBER = 20;

function dumpCursorKey(slug: string): string {
  return `${PROGRESS_KEY}:dump:${slug}`;
}

/**
 * The extension of a source URL, for the cache entry's name.
 *
 * The cache is content-addressed, so the name is a label rather than an address;
 * it still matters for a human reading the cache and for a host that sniffs a
 * type from it.
 */
function extensionOf(url: string): string {
  const withoutQuery = url.split(/[?#]/)[0] ?? "";
  const match = /\.[a-z0-9]{1,5}$/i.exec(withoutQuery);
  return match ? match[0].toLowerCase() : "";
}

export type { PlatformMeta };
