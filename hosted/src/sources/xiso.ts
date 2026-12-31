// Xbox XISO sets: the owner's trusted sets of trimmed Xbox images, and the check an image is read by
// range before a job downloads it (ADR-0070, amended 2026-12-18; ADR-0049, amended the same day).
//
// A Redump Xbox image is 7.83 GB whatever the game: its video partition, then the game partition at
// 0x18300000. An XISO is that game partition alone, trimmed of its unused sectors (a median 2.0 GB
// against the trusted ZIPs' 6.5 GB, measured over the 1,272 games the sets below name). hakuX opens
// one as it opens a full image (`nc_disc_open`, `native/core/xdvdfs.c`: the game partition at 0), and
// Argosy hands it the `.iso` as saved. Its bytes are not the catalogue's, so it is trusted by name, as
// a trusted set's RVZ or CHD is; r-Roms names none of these sets, and the owner chose to trust them.
//
// **The check, by range, before the whole download** (`checkXiso`): the volume descriptor at sector
// 32 carries `MICROSOFT*XBOX*MEDIA` at both ends; its root directory lists `default.xbe`, which every
// disc an Xbox boots has; that file begins `XBEH`; and its certificate's game regions include one the
// catalogue names, where every region it names is one the Xbox's three region flags decide. Three or
// four ranged reads of a few KiB. After the download, the file's SHA-1 is the one its set publishes.

import { regionsIn } from "./titles.ts";
import { utf8Decode } from "./bytes.ts";

/**
 * The owner's trusted XISO sets, by platform (owner's decision 2026-12-18). Found by archive.org's
 * search for "XEMU Ready" and "XISO" that day; each names its images as Redump does. Left out: a set
 * whose names carry no region, so none could be told from another release by name, and one whose images
 * are in 7z, which hakuX cannot open.
 *
 * | Identifier | Title | `.iso` files |
 * |---|---|---|
 * | `metal-gear-solid-2-substance-usa` | Microsoft Xbox - XEMU Ready Software Collection Part #1 | 516 |
 * | `microsoft-xbox-xemu.xisoready-software-collection-part-2` | … Part #2 | 459 |
 * | `microsoft-xbox-xemu-ready-software-collection-part-3` | … Part #3 | 4 |
 * | `007-from-russia-with-love-usa` | Microsoft Xbox - XISO redump (part 1) | 92 |
 */
// @full-only
export const XISO_SETS: Readonly<Record<string, readonly string[]>> = {
  xbox: [
    "metal-gear-solid-2-substance-usa",
    "microsoft-xbox-xemu.xisoready-software-collection-part-2",
    "microsoft-xbox-xemu-ready-software-collection-part-3",
    "007-from-russia-with-love-usa",
  ],
};
// @end-full
// @marketplace export const XISO_SETS: Readonly<Record<string, readonly string[]>> = {};

/** Whether a set's file is an XISO the index files by name: a loose `.iso` of a trusted XISO set. */
export function isXiso(identifier: string, name: string): boolean {
  // @full-only
  return /\.iso$/i.test(name) && Object.values(XISO_SETS).some((sets) => sets.includes(identifier));
  // @end-full
  // @marketplace // Any: a header says whether it is one before it is listed (`checkXiso`).
  // @marketplace return /\.iso$/i.test(name);
}

/** An XISO's name without its extension: `Mercenaries (USA, Europe).xiso.iso` is `Mercenaries (USA, Europe)`. */
export function xisoStem(name: string): string {
  return name.replace(/(?:\.xiso)?\.iso$/i, "");
}

/** Where the volume descriptor sits: sector 32 of the game partition, which is all an XISO holds. */
export const XISO_DESCRIPTOR = 0x10000;

const SECTOR = 2048;
const MAGIC = "MICROSOFT*XBOX*MEDIA";
/** The most of a root directory read: a game disc's is a few KiB, the largest of the 931 matched 94 KiB. */
const MAX_DIRECTORY = 512 * 1024;
/** The XBE header read first; the certificate is almost always inside it. */
const XBE_HEAD = 4096;

/** The XBE certificate's game-region flags (`XBEIMAGE_GAME_REGION_*`). */
const NORTH_AMERICA = 0x1;
const JAPAN = 0x2;
const REST_OF_WORLD = 0x4;

/** The regions a catalogue name may carry whose Xbox region flag is certain. Others are not judged. */
const REGION_FLAGS: Readonly<Record<string, number>> = {
  usa: NORTH_AMERICA,
  canada: NORTH_AMERICA,
  japan: JAPAN,
  world: NORTH_AMERICA | JAPAN | REST_OF_WORLD,
  ...Object.fromEntries(
    [
      "europe", "australia", "new zealand", "uk", "germany", "france", "spain", "italy", "netherlands", "sweden",
      "scandinavia", "austria", "switzerland", "belgium", "portugal", "denmark", "norway", "finland", "greece",
      "poland", "russia",
    ].map((region) => [region, REST_OF_WORLD]),
  ),
};

/** What an XISO's own header says, for the job's line. */
export interface XisoFacts {
  titleName: string;
  titleId: string;
  /** The certificate's region flags, low three bits. */
  regions: number;
}

/** Bytes of the image from `offset`, `length` long: a ranged read. */
export type RangeReader = (offset: number, length: number) => Promise<Uint8Array>;

/**
 * Read an XISO's header by range and judge it against the catalogue's game: its facts, or why it is
 * not this game's XISO. `size` is the image's size as its set lists it, `catalogueSize` the
 * catalogue's image's, which a trimmed image never exceeds.
 */
export async function checkXiso(
  read: RangeReader,
  catalogue: { title: string; rom: string; size: number | null },
  size: number,
): Promise<{ ok: true; facts: XisoFacts } | { ok: false; why: string }> {
  if (catalogue.size !== null && catalogue.size > 0 && size > catalogue.size) {
    return { ok: false, why: `its ${size} bytes are more than the catalogue's whole image (${catalogue.size}), so it is not trimmed from it` };
  }
  const disc = await readXiso(read, size);
  if (!disc.ok) return disc;
  const why = wrongRegion(disc.facts, catalogue);
  return why === null ? disc : { ok: false, why };
}

/**
 * Why an XISO's certificate does not fit the regions a release's names carry, or null: its game-region
 * flags include none of them (a PAL image under a USA name). **Judged only where every region named is
 * one the flags decide**, and the certificate names any: a debug or prototype disc may name none.
 */
export function wrongRegion(facts: XisoFacts, release: { title: string; rom: string }): string | null {
  const named = [...regionsIn(release.title), ...regionsIn(release.rom)].map((region) => region.toLowerCase());
  const flags = named.map((region) => REGION_FLAGS[region]);
  if (named.length === 0 || facts.regions === 0 || flags.some((flag) => flag === undefined)) return null;
  if (flags.some((flag) => (flag! & facts.regions) !== 0)) return null;
  return `its executable is for ${regionWords(facts.regions)}, not ${[...new Set(named)].join(", ")}`;
}

/**
 * Whether an image is an Xbox disc at all, whatever game it is: the volume descriptor, a root directory
 * inside the image with a `default.xbe`, an Xbox executable with a certificate. Its facts, or why not.
 * Maintenance asks this of every indexed XISO before a listing names one, and judges the facts' regions
 * against the image's own name (`intake/xiso-checks.ts`).
 */
export async function readXiso(read: RangeReader, size: number): Promise<{ ok: true; facts: XisoFacts } | { ok: false; why: string }> {
  if (!(size > XISO_DESCRIPTOR + SECTOR)) return { ok: false, why: `its ${size} bytes are too few for an Xbox image` };
  const descriptor = await read(XISO_DESCRIPTOR, SECTOR);
  if (descriptor.length < SECTOR || latin1(descriptor, 0, MAGIC.length) !== MAGIC || latin1(descriptor, 0x7ec, MAGIC.length) !== MAGIC) {
    return { ok: false, why: `it has no Xbox volume descriptor at ${XISO_DESCRIPTOR}, so it is not an XISO` };
  }
  const view = viewOf(descriptor);
  const rootSector = view.getUint32(20, true);
  const rootSize = view.getUint32(24, true);
  if (rootSize === 0 || rootSize > MAX_DIRECTORY || (rootSector + 1) * SECTOR > size) {
    return { ok: false, why: `its root directory (sector ${rootSector}, ${rootSize} bytes) is not inside the image` };
  }
  const directory = await read(rootSector * SECTOR, rootSize);
  const xbe = findEntry(directory, "default.xbe");
  if (xbe === null) return { ok: false, why: "its root directory has no default.xbe, so no Xbox boots it" };
  if (xbe.sector * SECTOR + xbe.size > size || xbe.size < 0x180) return { ok: false, why: "its default.xbe is not inside the image" };
  const xbeAt = xbe.sector * SECTOR;
  let head = await read(xbeAt, Math.min(XBE_HEAD, xbe.size));
  if (latin1(head, 0, 4) !== "XBEH") return { ok: false, why: "its default.xbe is not an Xbox executable" };
  const headView = viewOf(head);
  const base = headView.getUint32(0x104, true);
  const certificate = headView.getUint32(0x118, true) - base;
  if (!(certificate >= 0 && certificate + 0xb0 <= xbe.size)) return { ok: false, why: "its default.xbe has no certificate" };
  if (certificate + 0xb0 > head.length) {
    head = await read(xbeAt + certificate, 0xb0);
  } else {
    head = head.subarray(certificate, certificate + 0xb0);
  }
  if (head.length < 0xb0) return { ok: false, why: "its default.xbe's certificate could not be read" };
  const cert = viewOf(head);
  const facts: XisoFacts = {
    titleId: cert.getUint32(8, true).toString(16).padStart(8, "0"),
    titleName: utf16(head.subarray(0x0c, 0x0c + 80)),
    regions: cert.getUint32(0xa0, true) & (NORTH_AMERICA | JAPAN | REST_OF_WORLD),
  };
  return { ok: true, facts };
}

/** A directory entry by name, walked as the tree XDVDFS stores (left and right offsets in dwords). */
function findEntry(directory: Uint8Array, wanted: string): { sector: number; size: number } | null {
  const view = viewOf(directory);
  const seen = new Set<number>();
  const stack = [0];
  while (stack.length > 0) {
    const at = stack.pop()!;
    if (seen.has(at) || at + 14 > directory.length || seen.size > 4096) continue;
    seen.add(at);
    const left = view.getUint16(at, true);
    const right = view.getUint16(at + 2, true);
    // A sector's unused tail is padded with 0xFF: no entry there.
    if (left === 0xffff && right === 0xffff) continue;
    const length = directory[at + 13]!;
    if (at + 14 + length > directory.length) continue;
    if (latin1(directory, at + 14, length).toLowerCase() === wanted) return { sector: view.getUint32(at + 4, true), size: view.getUint32(at + 8, true) };
    if (left !== 0) stack.push(left * 4);
    if (right !== 0) stack.push(right * 4);
  }
  return null;
}

function regionWords(flags: number): string {
  const words = [flags & NORTH_AMERICA ? "North America" : "", flags & JAPAN ? "Japan" : "", flags & REST_OF_WORLD ? "the rest of the world" : ""];
  return words.filter((word) => word !== "").join(" and ");
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function latin1(bytes: Uint8Array, at: number, length: number): string {
  let out = "";
  for (let i = at; i < at + length && i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]!);
  return out;
}

function utf16(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i]! | (bytes[i + 1]! << 8);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

/** Whether a fetched image begins as an XISO: its first descriptor magic, from a read of the blob. */
export function startsAsXiso(descriptor: Uint8Array): boolean {
  return utf8Decode(descriptor.subarray(0, MAGIC.length)) === MAGIC;
}
