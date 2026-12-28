// A disc's own archive from a trusted set, served whole in place of the ZIP the plugin builds
// (ADR-0059).
//
// The sets r-Roms names for the disc platforms hold one ZIP per disc: its cue sheet and every track,
// under the names the sheet uses. Serving that file as the game's one download needs no preparation
// beyond fetching it, and it is complete whatever the catalogue's record of the disc lacks. The
// built ZIP (ADR-0016) proves every file by checksum but costs a download and a check per file, and
// refuses a disc whose tracks the catalogue files under another release (ADR-0058).
//
// The owner's rule (2026-11-29): speed comes first, and a checksum is kept where it is quick. So the
// trusted archive is the first choice, and the built ZIP is served instead only when it is ready now.
//
// **A ZIP only.** Both clients unpack a multi-file game's download as a ZIP and refuse anything else
// (Argosy `ResumableTransfer` `requireZip`, Grout `ExtractMultiFile`), so a 7z cannot stand in for it.

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "./blob.ts";
import { toBytes, utf8Decode } from "./bytes.ts";
import { noteKept } from "./discard.ts";
import { noteFailure } from "./health-log.ts";
import { SHEET, sheetStem } from "./disc-files.ts";
import { isDiscPlatform } from "./platforms.ts";
// @full-only
import { beyondAccount } from "./restricted.ts";
// @end-full
import { nextWait } from "./retry-wait.ts";
import { discNumber } from "./titles.ts";
// @full-only
import { trustedArchive, trustedKey, trustedSets, type TrustedCopy } from "./trusted.ts";
import { CollectionIndexer, archiveUrl, isZip, wantedKeys, type SetArchive } from "../providers/collections.ts";
// @end-full
import { baseOf } from "./names.ts";

/**
 * The sheet of a set that one disc's archive can stand for, or null: an optical platform, several
 * files, the sheets of one disc only (`SHEET`: cue, CloneCD or GDI), and no two files naming
 * different discs. A TOSEC disc can carry a cue sheet and a CloneCD one for the same image
 * (`X.cue`, `X.ccd`): that is one disc, named by its cue sheet, which every disc core reads.
 */
export function wholeSheet(platformSlug: string, roms: readonly string[]): string | null {
  if (roms.length < 2 || !isDiscPlatform(platformSlug)) return null;
  const sheets = roms.filter((rom) => SHEET.test(rom));
  if (sheets.length === 0 || new Set(sheets.map((sheet) => sheetStem(sheet).toLowerCase())).size !== 1) return null;
  const discs = new Set(roms.map((rom) => discNumber(rom)).filter((disc) => disc !== undefined && disc !== null));
  return discs.size > 1 ? null : (sheets.find((sheet) => !/\.ccd$/i.test(sheet)) ?? sheets[0]!);
}

/** Argosy reads a disc number only from this spelling (`RomMSibling.discNumber`), so it is the one used. */
const DISC_NUMBER = /\(Disc (\d+)\)/i;

/**
 * A game's files by numbered disc, in disc order. A disc's own files are its sheet, its image and
 * its tracks; `title` is the sheet's name without the extension, or null when the disc has no sheet.
 *
 * - A file with no disc number is a bonus disc filed with the game (*Final Fantasy VII (USA)* has an
 *   `(Interactive Sampler CD)`), and is in no disc.
 * - A game can hold two pressings of a disc (*Metal Gear Solid (USA)* has `(Disc 1)` and
 *   `(Disc 1) (Rev 1)`): the shortest sheet name is the plain one, and the other's files are left out.
 */
export function numberedDiscs<T extends { rom: string }>(files: readonly T[]): Array<{ disc: number; title: string | null; files: T[] }> {
  const byDisc = new Map<number, T[]>();
  for (const file of files) {
    const disc = Number(DISC_NUMBER.exec(file.rom)?.[1] ?? 0);
    if (disc >= 1) byDisc.set(disc, [...(byDisc.get(disc) ?? []), file]);
  }
  return [...byDisc]
    .sort((a, b) => a[0] - b[0])
    .map(([disc, numbered]) => {
      const sheet = numbered.filter((file) => SHEET.test(file.rom)).sort((a, b) => a.rom.length - b.rom.length || a.rom.localeCompare(b.rom))[0];
      // A disc that is one CHD (En-ROMs' discs, ADR-0091) is named by it.
      if (sheet === undefined && numbered.length === 1 && /\.chd$/i.test(numbered[0]!.rom)) return { disc, title: numbered[0]!.rom.replace(/\.chd$/i, ""), files: numbered };
      if (sheet === undefined) return { disc, title: null, files: numbered };
      const title = sheetStem(sheet.rom);
      return { disc, title, files: numbered.filter((file) => file.rom.startsWith(`${title}.`) || file.rom.startsWith(`${title} (Track `)) };
    });
}

/** One disc of a multi-disc game, as a set of its own, or null when it has no such disc with a sheet. */
export function discOfSet<T extends { rom: string }>(files: readonly T[], disc: number): { title: string; files: T[] } | null {
  const found = numberedDiscs(files).find((entry) => entry.disc === disc);
  return found === undefined || found.title === null ? null : { title: found.title, files: found.files };
}

/** Where a set's whole archive is remembered: under the trusted prefix, so it is kept (`keptRefs`). */
// @full-only
export function wholeKey(platformSlug: string, setName: string): string {
  return `${trustedKey("")}set:${platformSlug}:${setName}`;
}

export interface WholeCandidate {
  identifier: string;
  name: string;
  size: number;
  url: string;
}

/**
 * The trusted set's ZIP of this disc, from the platform's index, or null. Confident by name
 * (`trustedArchive`: title, region, revision, disc, special tags; by its own name only in a set folder,
 * `ownName`, the rule every other path uses), in a set r-Roms names, and a ZIP.
 * The newest set's copy when several hold it.
 */
export async function wholeCandidate(
  host: Host,
  game: { platformSlug: string; title: string; roms: readonly string[] },
): Promise<WholeCandidate | null> {
  const sheet = wholeSheet(game.platformSlug, game.roms);
  return sheet === null ? null : await discArchive(host, { platformSlug: game.platformSlug, title: game.title, sheet });
}

/** The trusted set's ZIP of the disc this sheet belongs to: one disc of a game, by the sheet's own name. */
export async function discArchive(host: Host, disc: { platformSlug: string; title: string; sheet: string }): Promise<WholeCandidate | null> {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const indexer = new CollectionIndexer(host.kv, { blobs });
  const names = { title: disc.title, rom: disc.sheet, platformSlug: disc.platformSlug };
  let trusted: ReadonlySet<string> | null = null;
  let chosen: SetArchive | null = null;
  for (const key of wantedKeys(disc.title, disc.sheet)) {
    for (const archive of await indexer.candidates(disc.platformSlug, key, blobs).catch(() => [])) {
      if (!isZip(archive.name) || !(archive.size > 0)) continue;
      if (trustedArchive(names, archive.name) !== null) continue;
      trusted ??= await trustedSets(host, disc.platformSlug);
      if (!trusted.has(archive.identifier)) continue;
      // An item only signed-in users may download, with no account saved: its fetch would end in a 401.
      if (await beyondAccount(host, archive.identifier)) continue;
      if (chosen === null || archive.published > chosen.published) chosen = archive;
    }
    if (chosen !== null) break;
  }
  return chosen === null ? null : { identifier: chosen.identifier, name: chosen.name, size: chosen.size, url: archiveUrl(chosen) };
}

/** The remembered whole archive, read one byte before it is believed: the cache evicts, KV does not. */
export async function heldWhole(host: Host, platformSlug: string, setName: string): Promise<TrustedCopy | null> {
  const key = wholeKey(platformSlug, setName);
  let copy: TrustedCopy | null = null;
  try {
    const raw = await host.kv.get(key);
    copy = raw === null ? null : (JSON.parse(raw) as TrustedCopy);
  } catch {
    copy = null;
  }
  if (copy === null || typeof copy.blob !== "string" || typeof copy.size !== "number") return null;
  try {
    if (toBytes(await host.cache.read(copy.blob, { offset: 0, length: 1 })).length > 0) return copy;
  } catch {
    // Evicted: forgotten below, and fetched again by the job.
  }
  await host.kv.delete(key);
  return null;
}

/**
 * The names and sizes in a cached ZIP, read from its own directory, or null when it cannot be read
 * here (ZIP64, or no directory found).
 *
 * Not Ether's `archive.list`: that refuses the whole archive when any member compresses more than
 * its ratio limit allows (`host_data.go`, "ZIP member exceeds size or compression-ratio limit"), and
 * a disc with a silent audio track is exactly that. Measured 2026-11-29: a PlayStation disc's ZIP fetched in
 * about 80 s and was then refused on the listing, twice. The ZIP is served as a file and Ether never
 * opens it, so that limit protects nothing here.
 */
export async function zipDirectory(host: Host, blob: string, size: number): Promise<Array<{ name: string; size: number }> | null> {
  const tailLength = Math.min(size, 66 * 1024);
  const tail = toBytes(await host.cache.read(blob, { offset: size - tailLength, length: tailLength }));
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let end = -1;
  for (let at = tail.length - 22; at >= 0; at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  const length = view.getUint32(end + 12, true);
  const offset = view.getUint32(end + 16, true);
  if (count === 0xffff || length === 0xffffffff || offset === 0xffffffff || offset + length > size) return null;
  const tailStart = size - tailLength;
  const bytes = offset >= tailStart ? tail.subarray(offset - tailStart, offset - tailStart + length) : toBytes(await host.cache.read(blob, { offset, length }));
  if (bytes.length < length) return null;
  const directory = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Array<{ name: string; size: number }> = [];
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > length || directory.getUint32(at, true) !== 0x02014b50) return null;
    const nameLength = directory.getUint16(at + 28, true);
    const skip = directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
    out.push({ name: utf8Decode(bytes.subarray(at + 46, at + 46 + nameLength)), size: directory.getUint32(at + 24, true) });
    at += 46 + nameLength + skip;
  }
  return out;
}

/** Where a multi-disc game's disc entries are remembered (`romm/discs.ts`, ADR-0062). */
export function discPlanKeyOf(platformSlug: string, gameId: number): string {
  return `discs:v2:${platformSlug}:${gameId}`;
}

export const REFUSED_PREFIX = "whole:v2:refused:";

/** Where a set's refused archive is remembered, so the request is not sent round the same fetch again. */
export function refusedKey(platformSlug: string, setName: string): string {
  return `${REFUSED_PREFIX}${platformSlug}:${setName}`;
}

/** How long an archive read and refused (no sheet inside) stands before it is tried again. */
export const REFUSED_MS = 6 * 60 * 60 * 1000;

/** Why this set's own archive was refused lately, or null. The set's built ZIP is served meanwhile. */
export async function refusedWhole(host: Host, platformSlug: string, setName: string, now: number = Date.now()): Promise<string | null> {
  try {
    const record = refusedRecord(await host.kv.get(refusedKey(platformSlug, setName)));
    return record !== null && now < record.until ? record.why : null;
  } catch {
    return null;
  }
}

/**
 * Whether a set's (or one disc's) own archive is its download, by one order for the listing, the disc
 * plan and the ticket (ADR-0059, ADR-0062): **a copy held first**, since it serves at once and a
 * refusal is about a fetch it no longer needs; then a refusal still standing (`REFUSED_MS`), when the
 * built ZIP is served instead; then the trusted set's archive the index names, to be fetched. A
 * refusal for a missing sheet never meets a held copy: such an archive is discarded, not kept.
 */
export type WholeState =
  | { kind: "held"; copy: TrustedCopy }
  | { kind: "refused"; why: string }
  | { kind: "candidate"; candidate: WholeCandidate }
  | { kind: "none" };

export async function wholeState(
  host: Host,
  set: { platformSlug: string; setName: string; title: string; roms: readonly string[] },
): Promise<WholeState> {
  const held = await heldWhole(host, set.platformSlug, set.setName);
  if (held !== null) return { kind: "held", copy: held };
  const refused = await refusedWhole(host, set.platformSlug, set.setName);
  if (refused !== null) return { kind: "refused", why: refused };
  const candidate = await wholeCandidate(host, { platformSlug: set.platformSlug, title: set.title, roms: set.roms });
  return candidate === null ? { kind: "none" } : { kind: "candidate", candidate };
}

/** A refused archive as stored: `tries` when fetching it failed that many times in a row (`nextWait`). */
interface RefusedRecord {
  until: number;
  why: string;
  tries?: number;
}

function refusedRecord(raw: string | null): RefusedRecord | null {
  const record = JSON.parse(raw ?? "null") as Partial<RefusedRecord> | null;
  if (typeof record?.until !== "number") return null;
  return { until: record.until, why: String(record.why ?? "refused"), ...(typeof record.tries === "number" ? { tries: record.tries } : {}) };
}

/**
 * Remember that a set's own archive is not its download for a while. One read and found to hold no
 * sheet, or gone from its address, stays refused for {@link REFUSED_MS}. One that could not be
 * fetched (`failed`) is tried again at once, then left alone for a wait that grows (ADR-0119): the
 * answer says whether the archive is refused now.
 */
export async function rememberRefused(host: Host, platformSlug: string, setName: string, why: string, failed: boolean): Promise<boolean> {
  const now = Date.now();
  const key = refusedKey(platformSlug, setName);
  const before = failed ? await Promise.resolve(host.kv.get(key)).then(refusedRecord).catch(() => null) : null;
  const wait = failed ? nextWait(before?.tries === undefined ? null : { tries: before.tries, until: before.until }, now, REFUSED_MS) : { until: now + REFUSED_MS };
  await host.kv.put(key, JSON.stringify({ ...wait, why: why.slice(0, 300) } satisfies RefusedRecord));
  if (wait.until <= now) return false;
  await noteFailure(host.kv, { platform: platformSlug, source: "trusted set archive", reason: "archive refused", sample: setName, until: wait.until }, now);
  return true;
}

/**
 * Fetch the candidate into the cache and remember it for the set. Refused, with the reason, when its
 * directory names no sheet: a cheap check (one or two reads of the cached file) that stops a ZIP of
 * something else being handed over as the disc. A directory that cannot be read here is not a
 * refusal: the set is trusted and matched by name, so it is served.
 */
export async function fetchWhole(
  host: Host,
  platformSlug: string,
  setName: string,
  candidate: WholeCandidate,
  /** The catalogue's files, to say how the archive compares; it is served either way. */
  files: ReadonlyArray<{ rom: string; size: number | null }>,
  /** For one disc of a game (`archive:<disc>`): serve it only at the size its entry declared. */
  exactSize = false,
): Promise<{ copy: TrustedCopy; note: string } | string> {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const fetched = await blobs.fetch(candidate.url, baseOf(candidate.name));
  // **A disc's entry declares the index's size** (`discPlan`), and Argosy refuses a smaller download. A file
  // uploaded again since the index was built is another size, so it is not this entry's. A whole set's
  // size is checked by neither client (`wholeSizes`), so its archive is served.
  if (exactSize && fetched.size !== candidate.size) {
    await blobs.discard([fetched.blob], "a set archive of another size than listed").catch(() => []);
    return `${candidate.identifier}/${candidate.name} is ${fetched.size} bytes, not the ${candidate.size} the index lists, so it is not served as this disc`;
  }
  const listed = await zipDirectory(host, fetched.blob, fetched.size).catch(() => null);
  const members = (listed ?? []).filter((member) => member.size > 0);
  if (listed !== null && !members.some((member) => SHEET.test(member.name))) {
    await blobs.discard([fetched.blob], "a set archive with no disc sheet").catch(() => []);
    return `${candidate.identifier}/${candidate.name} holds no disc sheet, so it is not served as this disc`;
  }
  const bySize = new Map(members.map((member) => [baseOf(member.name).toLowerCase(), member.size]));
  const same = files.filter((file) => file.size !== null && bySize.get(file.rom.toLowerCase()) === file.size).length;
  const origin = `${candidate.identifier}/${candidate.name}`;
  const copy: TrustedCopy = { blob: fetched.blob, size: fetched.size, name: baseOf(candidate.name), mime: "application/zip", origin, at: new Date().toISOString() };
  await host.kv.put(wholeKey(platformSlug, setName), JSON.stringify(copy));
  noteKept(copy.blob);
  return {
    copy,
    note:
      listed === null
        ? `${origin}: ${fetched.size} bytes, served whole; its directory could not be read here, so its files were not compared`
        : `${origin}: ${members.length} file${members.length === 1 ? "" : "s"}, ${fetched.size} bytes, served whole; ` +
          `${same} of the catalogue's ${files.length} file${files.length === 1 ? "" : "s"} are in it at the catalogued size`,
  };
}
// @end-full
// @marketplace export function discPlanKeyOf() { return ""; }
// @marketplace export async function wholeState() { return { kind: "none" }; }
