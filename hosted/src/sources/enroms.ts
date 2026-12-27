// En-ROMs (ADR-0091): archive.org's English Translation ROMs Collection, one DAT per platform.
//
// The item is access-restricted: every file, its DATs included, needs an archive.org login, kept
// across archive.org's redirect to its storage server. Each DAT ships as a ZIP holding one Logiqx
// `.dat`, and a cartridge platform's games are in one collection ZIP: one per-game ZIP per DAT
// `<machine>`, named `<machine>.zip`, holding that machine's `<rom>`s (`providers/enroms.ts`).
//
// **Pinned by dated file name**, so a collection update is a reviewed change to this table, not a
// silent catalogue change. The table is written by hand: the DAT's own platform names ("Super
// Famicom", "Famicom", "PC Engine") are not the plugin's. A platform may have several DATs (MSX,
// MSX2 and MSX Turbo-R are all `msx`).
//
// **Every DAT in the item, and why it is or is not read** (checked 2026-12-17). Each enabled
// row's collection ZIP was listed: every member is `<machine>.zip`, one per DAT machine.
// - Disc platforms (checked 2026-12-17) keep their games in a folder: per-game ZIPs of CHDs
//   (PlayStation, Saturn, Dreamcast, Mega CD), of `.3ds` files (3DS) or of ISOs (Xbox, PS3), loose
//   CHDs (PS2, PSP, PC Engine CD's `Discs/`) or RVZs and WADs (GameCube, Wii), or a `Discs/` folder of
//   CHDs inside the collection ZIP (PC-FX, 3DO, Neo Geo CD). The DAT names a disc by its CHD header's
//   SHA-1 (`<disk>`) and says nothing of where it is, so each file is pinned with its own checksums
//   (`enroms-disc-files.ts`). Every CHD is version 5 with the classic codecs (`cdlz,cdzl,cdfl` for a CD,
//   `lzma,zlib,huff,flac` for PS2 and PSP), no zstd. A row is enabled once its clients' usual cores
//   are checked to read its files (ADR-0091, decisions 17 and 18). One is not:
//   - **Xbox**: Argosy's only Xbox player is an external app it names `hakux`, whose source was not
//     found, and no firmware Grout knows has an Xbox emulator.
//   PlayStation 3 is read for Argosy, whose external players (ARMSX3, aPS3e) are handed the ISO; no
//   firmware Grout knows runs PS3, and the platform's other games are listed to both clients alike.
// - Not listed, because no catalogue here has the platform: Fujitsu FM-Towns, NEC PC-6001, Nokia
//   N-Gage, Zeebo, Xbox 360, and J2ME (its catalogue is left out, `pinned.ts`).

import type { DatRecord } from "./dat.ts";
import { ENROMS_DISC_FILES, type EnRomsDiscFile } from "./enroms-disc-files.ts";
import { resolvePlatform } from "./platforms.ts";

/** archive.org's identifier for the collection. */
export const ENROMS_ITEM = "En-ROMs";

/** One platform's En-ROMs DAT and the collection holding its games. */
export interface EnRomsCollection {
  /** The platform the games are listed under (`platforms.ts`). */
  slug: string;
  /** The DAT's file name under `DATs/`, dated: a ZIP holding one `.dat`. */
  dat: string;
  /** The collection under `En-ROMs/`: a ZIP whose members are per-game ZIPs named `<machine>.zip`, or a disc platform's folder. */
  collection: string;
  /** False for a platform listed but not read (the reason is in the table's comments). */
  enabled: boolean;
  /**
   * `zipped`: a collection ZIP of per-game ZIPs named `<machine>.zip`. `discs`: a disc platform's,
   * whose game files are pinned by `scripts/enroms-disc-files.ts` (`ENROMS_DISC_FILES`): a folder of
   * per-game ZIPs or of loose files, or a `Discs/` folder inside the collection ZIP.
   */
  layout: "zipped" | "discs";
  /**
   * A disc platform's forms read as a game's add-ons, after the platform's own (`enRomsDiscGames`): 3DS
   * `cia`, the update or DLC beside a translated `.3ds`, which Azahar installs and does not boot.
   */
  extras?: readonly string[];
  /**
   * A file in a folder of its game is left out of it (`enRomsDiscGames`): PlayStation 3's `DLC\`
   * packages and a save's `…SAVE0\` files, which no player boots and the translation does not need.
   */
  leavesOutFolders?: boolean;
}

/** A cartridge (or floppy) platform whose DAT and collection ZIP share one dated name. */
function zipped(slug: string, name: string): EnRomsCollection {
  return { slug, dat: `${name}.zip`, collection: `${name}.zip`, enabled: true, layout: "zipped" };
}

/** A disc platform, its game files pinned (`ENROMS_DISC_FILES`); read only when `enabled`. */
function disc(slug: string, dat: string, collection: string, enabled: boolean, more: Pick<EnRomsCollection, "extras" | "leavesOutFolders"> = {}): EnRomsCollection {
  return { slug, dat, collection, enabled, layout: "discs", ...more };
}

export const ENROMS_COLLECTIONS: readonly EnRomsCollection[] = [
  zipped("nes", "Nintendo - Famicom [T-En] Collection (30-07-2024)"),
  zipped("fds", "Nintendo - Family Computer Disk System [T-En] Collection (24-05-2024)"),
  zipped("snes", "Nintendo - Super Famicom [T-En] Collection (25-07-2024)"),
  zipped("gb", "Nintendo - Game Boy [T-En] Collection (24-06-2024)"),
  zipped("gbc", "Nintendo - Game Boy Color [T-En] Collection (02-08-2024)"),
  zipped("gba", "Nintendo - Game Boy Advance [T-En] Collection (25-07-2024)"),
  zipped("n64", "Nintendo - Nintendo 64 [T-En] Collection (19-03-2024)"),
  zipped("64dd", "Nintendo - Nintendo 64DD [T-En] Collection (21-02-2022)"),
  zipped("nds", "Nintendo - Nintendo DS [T-En] Collection (31-10-2023)"),
  // DSiWare: `.nds` files, which the DS catalogue lists.
  zipped("nds", "Nintendo - Nintendo DSi [T-En] Collection (25-07-2022)"),
  zipped("virtualboy", "Nintendo - Virtual Boy [T-En] Collection (21-07-2023)"),
  zipped("pokemon-mini", "Nintendo - Pokemon Mini [T-En] Collection (21-02-2022)"),
  zipped("genesis", "Sega - Mega Drive [T-En] Collection (25-06-2024)"),
  zipped("sms", "Sega - Master System [T-En] Collection (22-01-2024)"),
  zipped("gamegear", "Sega - Game Gear [T-En] Collection (18-01-2024)"),
  zipped("sg1000", "Sega - SG-1000 [T-En] Collection (12-02-2020)"),
  zipped("tg16", "NEC - PC Engine [T-En] Collection (25-06-2024)"),
  zipped("wonderswan", "Bandai - WonderSwan [T-En] Collection (29-11-2023)"),
  zipped("wonderswan-color", "Bandai - WonderSwan Color [T-En] Collection (06-10-2022)"),
  zipped("neo-geo-pocket-color", "SNK - Neo Geo Pocket Color [T-En] Collection (17-04-2023)"),
  zipped("msx", "Microsoft - MSX [T-En] Collection (01-07-2024)"),
  zipped("msx", "Microsoft - MSX2 [T-En] Collection (01-07-2024)"),
  zipped("msx", "Microsoft - MSX Turbo-R [T-En] Collection (03-07-2021)"),
  zipped("x1", "Sharp - X1 [T-En] Collection (17-03-2023)"),
  zipped("sharp-x68000", "Sharp - X68000 [T-En] Collection (07-07-2020)"),
  // The PC-8000 catalogue lists the PC-8800 series too.
  zipped("pc-8000", "NEC - PC-8001 [T-En] Collection (10-05-2022)"),
  zipped("pc-8000", "NEC - PC-8801 [T-En] Collection (22-12-2023)"),
  zipped("pc-9800-series", "NEC - PC-9801 [T-En] Collection (02-08-2024)"),

  disc("psx", "Sony - PlayStation [T-En] Collection (22-07-2024).zip", "Sony - PlayStation [T-En] Collection", true),
  disc("ps2", "Sony - PlayStation 2 [T-En] Collection (25-07-2024).zip", "Sony - PlayStation 2 [T-En] Collection", true),
  // Per-game ZIPs of an ISO, two with the packages it is played with (an update, the translation's own).
  disc("ps3", "Sony - PlayStation 3 [T-En] Collection (18-02-2024).zip", "Sony - PlayStation 3 [T-En] Collection", true, { leavesOutFolders: true }),
  disc("psp", "Sony - PlayStation Portable [T-En] Collection (25-06-2024).zip", "Sony - PlayStation Portable [T-En] Collection", true),
  disc("saturn", "Sega - Saturn [T-En] Collection (25-07-2024).zip", "Sega - Saturn [T-En] Collection", true),
  disc("dc", "Sega - Dreamcast [T-En] Collection (24-05-2024).zip", "Sega - Dreamcast [T-En] Collection", true),
  disc("segacd", "Sega - Mega CD [T-En] Collection (15-05-2022).zip", "Sega - Mega CD [T-En] Collection", true),
  disc("turbografx-cd", "NEC - PC Engine CD [T-En] Collection (29-04-2024).zip", "NEC - PC Engine CD [T-En] Collection", true),
  disc("ngc", "Nintendo - GameCube [T-En] Collection (26-06-2024).zip", "Nintendo - GameCube [T-En] Collection", true),
  disc("wii", "Nintendo - Wii [T-En] Collection (28-04-2024).zip", "Nintendo - Wii [T-En] Collection", true),
  // Per-game ZIPs of a `.3ds`; three hold a `.cia` beside it: Monster Hunter's two translations are an
  // update over the untranslated game, Fire Emblem If's carries a DLC.
  disc("3ds", "Nintendo - Nintendo 3DS [T-En] Collection (16-02-2024).zip", "Nintendo - Nintendo 3DS [T-En] Collection", true, { extras: ["cia"] }),
  // Per-game ZIPs of an XISO; The Wild Rings' also holds a save folder, left out.
  disc("xbox", "Microsoft - XBOX [T-En] Collection (23-03-2023).zip", "Microsoft - XBOX [T-En] Collection", true, { leavesOutFolders: true }),
  disc("pc-fx", "NEC - PC-FX [T-En] Collection (26-10-2021).zip", "NEC - PC-FX [T-En] Collection (26-10-2021).zip", true),
  disc("3do", "Panasonic - 3DO Interactive Multiplayer [T-En] Collection (02-04-2023).zip", "Panasonic - 3DO Interactive Multiplayer [T-En] Collection (02-04-2023).zip", true),
  disc("neo-geo-cd", "SNK - Neo Geo CD [T-En] Collection (05-02-2024).zip", "SNK - Neo Geo CD [T-En] Collection (05-02-2024).zip", true),
];

/** The enabled En-ROMs collections for a platform, in table order; none for most. */
export function enRomsOf(slug: string): EnRomsCollection[] {
  return ENROMS_COLLECTIONS.filter((entry) => entry.enabled && entry.slug === slug);
}

/** The platforms with an enabled En-ROMs collection of this layout (or any), sorted. */
function enabledSlugs(layout?: EnRomsCollection["layout"]): readonly string[] {
  return [...new Set(ENROMS_COLLECTIONS.filter((entry) => entry.enabled && (layout === undefined || entry.layout === layout)).map((entry) => entry.slug))].sort();
}

/** Every platform with an enabled En-ROMs collection, sorted. */
export const ENROMS_SLUGS: readonly string[] = enabledSlugs();

/** The platforms whose enabled En-ROMs collection is a ZIP of per-game ZIPs (cartridges and floppies). */
export const ENROMS_ZIPPED_SLUGS: readonly string[] = enabledSlugs("zipped");

/** The disc platforms whose En-ROMs files are pinned and read. */
export const ENROMS_DISC_SLUGS: readonly string[] = enabledSlugs("discs");

const base = `https://archive.org/download/${ENROMS_ITEM}`;

/** Where a platform's zipped DAT is served (it needs the archive.org login). */
export function enRomsDatUrl(entry: EnRomsCollection): string {
  return `${base}/DATs/${encodeURIComponent(entry.dat)}`;
}

/** A platform's collection ZIP itself, which archive.org serves by range (it needs the archive.org login). */
export function enRomsCollectionUrl(entry: EnRomsCollection): string {
  return `${base}/${ENROMS_ITEM}/${encodeURIComponent(entry.collection)}`;
}

/**
 * A file of a collection by its path in it (`EnRomsDiscFile.at`): a loose file, or a member of a ZIP,
 * which archive.org's extractor serves alone. Each path segment is encoded on its own.
 */
export function enRomsFileUrl(entry: EnRomsCollection, path: string): string {
  return [enRomsCollectionUrl(entry), ...(path === "" ? [] : path.split("/").map(encodeURIComponent))].join("/");
}

/** A member of a platform's collection ZIP, which archive.org's extractor serves alone (one level deep). */
export function enRomsMemberUrl(entry: EnRomsCollection, member: string): string {
  return `${enRomsCollectionUrl(entry)}/${encodeURIComponent(member)}`;
}

/**
 * A disc DAT's records as the games the platform lists, before each is joined to its pinned file (the
 * import) or pinned (`scripts/enroms-disc-files.ts`), so both choose the same files:
 * - the docs' `_` machines are not games, and with `leavesOutFolders` a file in a folder of its game is
 *   left out of it;
 * - a disk is its CHD; a `<rom>` is read in the platform's forms and the collection's `extras`;
 * - a game with a file of any other form is left out whole: its played file alone may not be the
 *   translation (3DS's Rocket Slime 3 ships `.arc` patches beside its `.cia`);
 * - so is a game with none of the platform's own forms (an add-on alone, which nothing boots);
 * - each game's files are ordered by form, the platform's own first, so the file a client launches
 *   leads its set: Argosy launches the first top-level file of an unpacked set in a form the platform
 *   takes, and its 3DS forms include `cia` (`ZipExtractor.kt`, `classifyExtractedFile`).
 */
export function enRomsDiscGames(entry: EnRomsCollection, records: readonly DatRecord[]): DatRecord[] {
  const own = resolvePlatform(entry.slug)?.extensions ?? [];
  const forms = [...own, ...(entry.extras ?? [])];
  const formOf = (record: DatRecord): number =>
    record.chdSha1 !== undefined ? 0 : forms.indexOf(record.romName.slice(record.romName.lastIndexOf(".") + 1).toLowerCase());
  const games = new Map<string, DatRecord[]>();
  for (const record of records) {
    if (record.gameName.startsWith("_")) continue;
    if (entry.leavesOutFolders === true && /[\\/]/.test(record.romName)) continue;
    const held = games.get(record.gameName);
    if (held === undefined) games.set(record.gameName, [record]);
    else held.push(record);
  }
  const kept: DatRecord[] = [];
  for (const files of games.values()) {
    const ranks = files.map(formOf);
    if (ranks.some((rank) => rank < 0) || !ranks.some((rank) => rank < own.length)) continue;
    const ordered = files.map((file, at) => ({ file, rank: ranks[at]! })).sort((a, b) => a.rank - b.rank);
    for (const { file } of ordered) kept.push(file);
  }
  return kept;
}

/** A disc platform's pinned file of this name (`ENROMS_DISC_FILES`), or null. */
export function pinnedDiscFile(entry: EnRomsCollection, name: string): EnRomsDiscFile | null {
  return ENROMS_DISC_FILES[entry.dat]?.find((file) => file.name === name) ?? null;
}

/**
 * A disc platform's DAT record as its pinned file: a disk's CHD with the file's own size and checksums
 * when its header's SHA-1 is the DAT's, a `<rom>` when its SHA-1 is. Null when the collection does not
 * hold it so.
 */
export function pinnedDiscRecord(entry: EnRomsCollection, record: DatRecord): DatRecord | null {
  const file = pinnedDiscFile(entry, record.romName);
  if (file === null) return null;
  if (record.chdSha1 !== undefined ? file.chd !== record.chdSha1 : file.sha1 !== record.sha1) return null;
  const { chdSha1: _header, ...rest } = record;
  return { ...rest, size: file.size, crc32: file.crc32, sha1: file.sha1, md5: record.chdSha1 !== undefined ? "" : record.md5 };
}

/**
 * The ZIP that holds a pinned file, and the file's stored name in it: a per-game ZIP in a folder
 * collection (`<game>.zip`), or the collection ZIP itself (PC-FX, 3DO, Neo Geo CD: 288 MB to 1.76 GB);
 * null for a loose file. The host takes the member out alone (ether#1618, `http.fetchToCache` with
 * `member`, since Ether v0.4.2-beta.7), so a disc costs its own bytes, not its ZIP's (ADR-0106).
 */
export function enRomsHoldingZip(entry: EnRomsCollection, file: EnRomsDiscFile): { name: string; url: string; member: string } | null {
  const path = file.at === "" ? file.name : file.at;
  if (entry.collection.endsWith(".zip")) return { name: entry.collection, url: enRomsCollectionUrl(entry), member: path };
  const at = path.indexOf(".zip/");
  if (at < 0) return null;
  const zip = path.slice(0, at + ".zip".length);
  return { name: zip, url: enRomsFileUrl(entry, zip), member: path.slice(at + ".zip/".length) };
}

/** Where a pinned file of an enabled disc platform is, for the file of this SHA-1; null when none is pinned. */
export function enRomsDiscFileUrl(
  sha1: string,
  files: Readonly<Record<string, readonly EnRomsDiscFile[]>> = ENROMS_DISC_FILES,
): { entry: EnRomsCollection; file: EnRomsDiscFile; url: string } | null {
  const wanted = sha1.trim().toLowerCase();
  if (wanted === "") return null;
  for (const entry of ENROMS_COLLECTIONS) {
    if (!entry.enabled || entry.layout !== "discs") continue;
    const file = files[entry.dat]?.find((each) => each.sha1 !== "" && each.sha1 === wanted);
    if (file !== undefined) return { entry, file, url: enRomsFileUrl(entry, file.at === "" ? file.name : file.at) };
  }
  return null;
}
