// Games inside one big zip per machine (ADR-0041): TOSEC packs, read member by member.
//
// **Why.** The set index keys each *file of an item*, one archive per game. archive.org holds several
// machines' games only as one TOSEC zip per machine — `example-zx81-tosec-pack` is one 5 MB zip
// of 1,421 per-game zips, `example-pc-8801-tosec-pack` one 632 MB zip of 4,040 — so the index saw one
// archive named after the pack and those platforms had no playable source at all.
//
// **How a pack is read: archive.org's own member listing.** `https://archive.org/download/<id>/<zip>/`
// redirects to the storage server's `view_archive.php`, which answers an HTML table of the zip's
// members with their sizes, from the server's own copy: nothing is downloaded. Measured 2026-11-23 on
// eleven packs: 1.6–2.6 s and 155 KB–1.9 MB a listing (7.0 and 7.4 s for 1.35 and 1.5 MB), every
// member a per-game `.zip` (`.7z` in Neo Kobe's X1 set). Ether's host offers no remote alternative: `archive.list` takes a blob
// reference only (`internal/plugins/host_data.go`, v0.3.18), so reading the zip's directory ourselves
// would mean range-parsing ZIP in the guest; the listing is one fetch in a job.
//
// **How a member is served: archive.org extracts it.** `https://archive.org/download/<id>/<zip>/<member>`
// answers the member alone (an inner per-game zip, 0.7–188 KB in the measurements, served in 1–2.5 s
// even out of the 632 MB pack). So an indexed member is named `<zip>/<member>` and its URL is
// the ordinary `archiveUrl`: the job downloads and verifies it like any per-game archive, and a
// `container` source over that URL lets Ether open the inner zip and check the catalogue's digests.
// archive.org answers that URL without `Range` support, which Ether handles by downloading the volume
// whole (`openVolumeRef`, `kindstream/container.go`); at these sizes that is a second.
//
// **A member the extractor refuses is read by range.** archive.org's listing collapses repeated
// spaces in a member name, and its extractor then finds no such member: every member of
// `example-pet-tosec-pack-2000` sits under `Commodore Pet  [TOSEC]/` (two spaces) and answers 503.
// The pack ZIP itself answers ranged requests, so on a 503 the resolver reads the member from it
// (`sources/ranged-zip.ts`), matching the listing's name to the stored one with each run of spaces as
// one. Measured 2026-12-17: all 33 PET members came out with their directory's CRC-32 that way.

import { decodeEntities } from "../sources/reader.ts";

/**
 * Platforms whose games archive.org holds as a TOSEC pack, by slug: their set search also asks for
 * TOSEC uploads (`setQuery`), and a set of theirs holding at most {@link PACK_ARCHIVES_PER_SET}
 * archives is read inside. No other platform's index changes.
 *
 * Amstrad CPC, Atari ST, Sharp X68000 and VIC-20 joined on 2026-12-18: their per-game sets miss much
 * of the catalogue, and of eight one-file games a pack named, the pack's file had the catalogue's
 * CRC-32 in 7, 6, 8 and 8 (games with a source, measured offline: 2,848 → 4,174 of 4,313; 802 → 13,285
 * of 18,884; 998 → 1,386 of 1,750; 375 → 3,032 of 3,388).
 *
 * Nintendo DS joined on 2026-12-18 for one pack that is not TOSEC's: `example-ds-no-intro-zipped`,
 * a set r-Roms names, is one 234 GB ZIP64 (`DS.zip`) of 7,374 per-game ZIPs, which archive.org lists
 * in 2.4 s (2.0 MB) and extracts one at a time (3 to 5 MB members in about 3 s). Of nine one-file
 * games' members fetched, seven had the catalogue's CRC-32 and size; the other two are
 * served as a trusted set's copies on a confident name match
 * (ADR-0049). Games with a source, measured offline: 4,840 → 16,752 of 17,222.
 *
 * ZX Spectrum, MSX and PC-98 joined later the same day, once a member is taken only from the wanted
 * file's TOSEC format folder (`otherFormatFolder`): ZX Spectrum's 2 of 10 had been snapshots (`[Z80]`)
 * picked for the catalogue's tapes, and 15 of 20 `[TZX]` members then held the catalogue's CRC-32; MSX
 * 7 of 12, PC-98 8 of 12. ZX Spectrum's pack lists in 18 MB, over `http.fetch`'s 10 MiB, so it is
 * listed from its ZIP's directory (`rangedZipFiles`). Games with a source, offline: ZX Spectrum 0 →
 * 1,978 of 2,498, MSX 1,009 → 1,105 of 2,232, PC-98 163 → 793 of 2,990.
 *
 * NES, Mega Drive and Videopac G7400 joined later still, each for a set asked for by identifier
 * (`SET_IDENTIFIERS`): TOSEC's NES pack, Myrient's Mega Drive upload (`PACK_SETS`) and the complete
 * Odyssey 2 / Videopac pack. None is a set r-Roms names, so a member serves only when its bytes are the
 * catalogue's (ADR-0049's first rule); sampled, 18 of 20, 20 of 20 and 16 of 17 were. Games with a
 * source, offline: NES 6,596 → 12,609 of 14,005, Mega Drive 3,511 → 5,798 of 6,106, G7400 0 → 17 of 32.
 *
 * Amiga joined on 2026-12-20 for TOSEC's 2016 pack (`example-amiga-tosec-pack-2016`, one 40.5 GB ZIP
 * of 73,990 per-game ZIPs, listed from its directory); its 2012 pack is left unopened
 * (`UNOPENED_PACKS`). Games with a source, with the plugin's own build against archive.org: 15,654 →
 * 48,204 of 61,480 (listed by default 7,390 → 11,101 of 16,399), `.exe` games 3 → 1,061 of 1,064, and
 * multi-disk sets complete 1,908 → 6,854 of 7,747. Sampled, 18 of 20 one-file members and 13 of 13
 * disks of four multi-disk sets held the catalogue's CRC-32.
 */
export const PACK_PLATFORMS: ReadonlySet<string> = new Set([
  "acpc",
  "amiga",
  "atari-st",
  "atari800",
  "c128",
  "c16",
  "cpet",
  "enterprise",
  "genesis",
  "msx",
  "nes",
  "nds",
  "pc-8000",
  "pc-9800-series",
  "sharp-x68000",
  "tvc",
  "videopac-g7400",
  "vic-20",
  "x1",
  "zx81",
  "zxs",
]);

/**
 * The most archives a set may hold and still be read as packs. A TOSEC pack item holds one zip (the
 * 2012 and 2016 uploads measured); a per-game set holds one per game, and is never opened.
 */
export const PACK_ARCHIVES_PER_SET = 2;

/**
 * Sets read as packs whatever their archive count: Myrient's Mega Drive upload holds eight zips, one
 * per authority and machine (`Mega Drive & Genesis [TOSEC].zip`, `… (Aftermarket) [No-Intro].zip`,
 * the 32X's and Mega CD's), every one of them a pack of per-game zips (measured 2026-12-18).
 *
 * A set named here is opened on any platform, not only a pack platform. `nongoodvpac-finale` is one
 * ZIP of 1,123 loose Videopac carts (`NonGoodVPac.zip`, 2 MB), 16 of them carts of MAME's Videopac list
 * no other set holds, each found by its CRC-32 and size (ADR-0100).
 */
// @full-only
export const PACK_SETS: ReadonlySet<string> = new Set(["sega-mega-drive-genesis-no-intro_202603", "nongoodvpac-finale"]);
// @end-full
// @marketplace export const PACK_SETS: ReadonlySet<string> = new Set();

/**
 * Packs a pack platform's search finds that are never opened: each stays the one archive it is, which
 * matches no game. `Commodore_Amiga_TOSEC_2012_04_10` (61,762 per-game zips) is mostly the 2016 pack's
 * games again (44,634 of its member names are also there), and reading both made Amiga's name buckets
 * 101.7 MB, read by every listing page. Measured 2026-12-20 with the plugin's own build: the 2016 pack
 * alone gives a source to 48,204 of 61,480 Amiga games against 48,271 with both, in 55.8 MB.
 */
// @full-only
export const UNOPENED_PACKS: ReadonlySet<string> = new Set(["Commodore_Amiga_TOSEC_2012_04_10"]);
// @end-full
// @marketplace export const UNOPENED_PACKS: ReadonlySet<string> = new Set();

/** One item of many machines' DAT ZIPs, and the ZIPs of it that are a platform's, by how their names begin. */
export interface DatPack {
  id: string;
  /** The start of each wanted ZIP's name, without its folders (`Commodore C64 - Games - `, `msx1_cart.zip`). */
  zips: readonly string[];
  /** Only signed-in users may download the item: it is read only on an install with an archive.org account. */
  account?: true;
}

/** TOSEC's 2024 backup: one ZIP per TOSEC DAT, 2,836 of them, public (ADR-0108). */
// @full-only
export const EF_TOSEC = "ef_tosec_backup_2024";
// @end-full

/** TOSEC 2025-03-13: one ZIP per TOSEC DAT, 3,109 of them, in per-machine folders; signed-in users only (ADR-0108). */
// @full-only
export const TOSEC_MAIN = "tosec-main";
// @end-full

/**
 * TOSEC 2025-03-13's Commodore Amiga update pack: 24 public DAT ZIPs of per-game `.zip` archives,
 * compressed with deflate (ADR-0041, ADR-0108).
 */
// @full-only
export const AMIGA_TOSEC_2025 = "tosec-2025-03-13-update-pack-commodore-amiga";
// @end-full

/**
 * MAME 0.202's software lists, merged: one ZIP per list (`msx1_cart.zip`), each a ZIP of per-game ZIPs
 * named by MAME's short name (`msx1_cart/aleste.zip`), a clone inside its parent's. Public. Its members
 * are found by a game's short name (`softwareListArchive`), which no title matches.
 */
// @full-only
export const SOFTWARE_LIST_ITEM = "MAME_0.202_Software_List_ROMs_merged";
// @end-full
// @marketplace export const SOFTWARE_LIST_ITEM = "";

/** The DAT ZIPs of these TOSEC systems (`<system> - …`) in the public 2024 backup, and in TOSEC 2025 too when `newer`. */
// @full-only
function tosec(systems: readonly string[], newer = false): DatPack[] {
  const zips = systems.map((system) => `${system} - `);
  return newer ? [{ id: EF_TOSEC, zips }, { id: TOSEC_MAIN, zips, account: true }] : [{ id: EF_TOSEC, zips }];
}
// @end-full

/**
 * **Items holding many machines' games as one ZIP per DAT, read per platform** (ADR-0108), by slug: a
 * set is otherwise read inside only with at most {@link PACK_ARCHIVES_PER_SET} archives or when named in
 * {@link PACK_SETS}, and these hold thousands. Each ZIP of the item whose name begins with one of the
 * platform's prefixes is its own set of the build, read as a pack from its own directory by range
 * (`SetSource.directory`): a TOSEC DAT ZIP's loose members are held by CRC-32 and size (ADR-0100), a
 * software list's per-game ZIPs by name. ZIP only: a 7z's members cannot be read by range.
 *
 * The public 2024 backup is read wherever it adds games; TOSEC 2025 as well only where it adds more
 * (`newer`), and after it, so a member both hold is served from the public item and an install without
 * an account still gets every game the public one has. C64 reads every TOSEC DAT since its packed buckets
 * keep a member's CRC-32 and size apart from its name (ADR-0109); ZX Spectrum reads its Games DATs alone.
 */
// @full-only
export const DAT_PACKS: Readonly<Record<string, readonly DatPack[]>> = {
  "3ds": tosec(["Nintendo 3DS"]),
  acpc: tosec(["Amstrad CPC"], true),
  amiga: [{ id: AMIGA_TOSEC_2025, zips: ["Commodore Amiga - "] }],
  arduboy: tosec(["Arduboy Arduboy"]),
  "atari-st": tosec(["Atari ST"], true),
  atari5200: tosec(["Atari 5200"]),
  atari7800: tosec(["Atari 7800"]),
  atari800: tosec(["Atari 8bit"], true),
  c128: tosec(["Commodore C128"], true),
  c64: [...tosec(["Commodore C64"], true), { id: SOFTWARE_LIST_ITEM, zips: ["c64_cart.zip"] }],
  cpet: tosec(["Commodore PET"]),
  enterprise: tosec(["Enterprise 64 & 128"]),
  "fairchild-channel-f": tosec(["Fairchild VES & Channel F"]),
  fds: tosec(["Nintendo Famicom Disk System"]),
  gamegear: tosec(["Sega Game Gear"]),
  gb: tosec(["Nintendo Game Boy"], true),
  gba: tosec(["Nintendo Game Boy Advance"], true),
  gbc: tosec(["Nintendo Game Boy Color"], true),
  genesis: tosec(["Sega Mega Drive & Genesis"]),
  intellivision: tosec(["Mattel Intellivision"]),
  jaguar: tosec(["Atari Jaguar"], true),
  lynx: tosec(["Atari Lynx"]),
  mac: tosec(["Apple Macintosh"]),
  msx: [
    ...tosec(["MSX MSX", "MSX MSX2", "MSX MSX2+", "MSX TurboR"]),
    { id: SOFTWARE_LIST_ITEM, zips: ["msx1_cart.zip", "msx2_cart.zip", "msx1_flop.zip", "msx2_flop.zip", "msxr_flop.zip", "msx1_cass.zip"] },
  ],
  n64: tosec(["Nintendo 64"]),
  nds: tosec(["Nintendo DS"]),
  "neo-geo-pocket-color": tosec(["SNK Neo-Geo Pocket Color"]),
  nes: tosec(["Nintendo Famicom & Entertainment System"], true),
  "pc-8000": tosec(["NEC PC-8801", "NEC PC-8001"]),
  "pc-9800-series": [...tosec(["NEC PC-9801", "NEC PC-9821"]), { id: SOFTWARE_LIST_ITEM, zips: ["pc98.zip"] }],
  sega32: tosec(["Sega 32X"]),
  segacd: tosec(["Sega Mega-CD & Sega CD"]),
  sg1000: tosec(["Sega Game 1000"]),
  "sharp-x68000": tosec(["Sharp X68000"]),
  sms: tosec(["Sega Mark III & Master System"], true),
  supervision: tosec(["Watara Supervision"]),
  tg16: tosec(["NEC PC-Engine & TurboGrafx-16"]),
  vectrex: tosec(["GCE Vectrex"]),
  "vic-20": tosec(["Commodore VIC20"], true),
  x1: tosec(["Sharp X1", "Sharp X1 Turbo"]),
  zx81: tosec(["Sinclair ZX81"]),
  zxs: tosec(["Sinclair ZX Spectrum - Games"]),
};
// @end-full
// @marketplace export const DAT_PACKS: Readonly<Record<string, readonly DatPack[]>> = {};

/** The DAT ZIPs of `files` (an item's) that are `pack`'s: a ZIP whose name, without its folders, begins with one of its prefixes. */
export function datPackZips<T extends { name: string }>(pack: DatPack, files: readonly T[]): T[] {
  return files.filter((file) => {
    const base = file.name.slice(file.name.lastIndexOf("/") + 1);
    return /\.zip$/i.test(base) && pack.zips.some((prefix) => base.startsWith(prefix));
  });
}

/** A game's MAME short names, its own then its parent's: what a software list files it under. */
export function softwareListNames(game: { setName?: string; cloneOf?: string }): string[] {
  return [...new Set([game.setName ?? "", game.cloneOf ?? ""].map((name) => name.trim()).filter((name) => /^[a-z0-9_]+$/i.test(name)))];
}

/** Whether `slug` reads a MAME software list, so its games' short names find copies. */
export function readsSoftwareList(slug: string): boolean {
  return (DAT_PACKS[slug] ?? []).some((pack) => pack.id === SOFTWARE_LIST_ITEM);
}

/**
 * Whether an indexed archive is a software list's per-game ZIP for one of these short names:
 * `<list>.zip/[<list>/]<name>.zip` of {@link SOFTWARE_LIST_ITEM}. The short name is the identity within
 * the list, so it needs no title to agree; the bytes are still the catalogue's or refused at play.
 */
export function softwareListArchive(archive: { identifier: string; name: string }, names: readonly string[]): boolean {
  if (archive.identifier !== SOFTWARE_LIST_ITEM || names.length === 0) return false;
  const match = /^[^/]+\.zip\/(?:[^/]+\/)?([^/]+)\.zip$/i.exec(archive.name);
  if (match === null) return false;
  const stem = match[1]!.toLowerCase();
  return names.some((name) => name.toLowerCase() === stem);
}

/**
 * The longest a pack's listing may take, and the slice a job must have left to start one. Measured
 * 2026-11-23: 1.4–2.6 s for most packs, 7.0 s (Enterprise, 1.35 MB) and 7.4 s (the 2016 C16 pack,
 * 1.5 MB) at most. `example-atari-8-bit-tosec-pack` took 12.7 s for 10.6 MB of listing,
 * which is over `http.fetch`'s 10 MiB anyway and holds loose `.atr` files, not archives.
 */
export const PACK_LISTING_MS = 10_000;

/** One member of a pack, as archive.org's listing names it. */
export interface PackMember {
  name: string;
  size: number;
  /**
   * Its CRC-32, eight lower-case hex digits, when the pack's own ZIP directory was read: archive.org's
   * listing has none. A loose member is indexed only with one (ADR-0100).
   */
  crc32?: string;
}

/**
 * Whether a pack member is a loose file that may be a game: not an archive (those are indexed by name,
 * ADR-0041), and not a text, picture or page beside the games. Such a member is a copy only by the
 * CRC-32 and size its pack's directory gives it (ADR-0100).
 */
export function looseMember(name: string): boolean {
  if (name === "" || name.endsWith("/")) return false;
  if (/\.(zip|7z|rar|gz|tgz|tar|bz2|xz)$/i.test(name)) return false;
  return !/\.(txt|nfo|diz|doc|pdf|rtf|htm|html|xml|json|md|ini|cfg|dat|sfv|md5|sha1|jpg|jpeg|png|gif|bmp|ico|db)$/i.test(name);
}

/** One file row of the listing: the link's text, then the size cell. Hoisted: one `RegExp` per module. */
const ROW = /<tr><td><a [^>]*>([^<]*)<\/a>.*?<td id="size">(\d+)/g;

/**
 * The members of a zip, from archive.org's `view_archive.php` listing. Directory rows carry no link
 * and no size, so they are not members. An answer that is not such a table gives none.
 */
export function parseArchiveListing(html: string): PackMember[] {
  const members: PackMember[] = [];
  for (const match of html.matchAll(ROW)) {
    const name = decodeEntities((match[1] ?? "").replace(/&nbsp;/gi, "\u00a0")).trim();
    const size = Number.parseInt(match[2] ?? "", 10);
    if (name === "" || name.endsWith("/") || !Number.isFinite(size) || size <= 0) continue;
    members.push({ name, size });
  }
  return members;
}

/** Whether an indexed name is a member of a pack: `<zip>/<member>`. */
export function inPack(name: string): boolean {
  return /\.(zip|7z|rar)\//i.test(name);
}

/**
 * A member of a ZIP pack split into the pack (`zip`) and the member's path inside it, as archive.org's
 * listing spells it; null for any other name, or a pack in another format, which is not read by range.
 */
export function packZipMember(name: string): { zip: string; member: string } | null {
  const at = name.search(/\.zip\//i);
  if (at < 0 || /\.(7z|rar)\//i.test(name.slice(0, at))) return null;
  return { zip: name.slice(0, at + 4), member: name.slice(at + 5) };
}

/** A pack member's own file name, without the pack and its folders; any other name unchanged. */
export function memberBase(name: string): string {
  return inPack(name) ? name.slice(name.lastIndexOf("/") + 1) : name;
}
