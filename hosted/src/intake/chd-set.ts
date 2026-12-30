// A multi-disc game's CHDs, zipped for Grout (ADR-0070, amended 2026-12-19).
//
// Since 2026-12-17 a multi-disc game whose every disc a trusted Redump CHD set holds is listed to Argosy
// as one CHD a disc (`romm/discs.ts`). Grout unpacks a multi-file game's ZIP into a folder and launches
// the playlist in it (`download/extract.go`, `ExtractMultiFile`, `multiFileGamePath`), so it keeps one
// download: until now the ZIP of every disc's cue sheet and tracks. A three-disc game is 2.88 GB
// that way, and 1.37 GB as its three CHDs.
//
// **The ZIP is the item.** Ether has no archive writer: it streams a multi-part item's parts in order as
// one stream, and the plugin lays a stored ZIP out as parts (`sources/zip-layout.ts`). So a game whose
// CHDs Grout gets is **published** with its discs' CHDs as its parts, a header before each and the
// playlist and directory last, each header written from the CHD's name, size and CRC-32. archive.org
// publishes every file's CRC-32, and the set index keeps a CHD's (`DiscImage.crc32`).
//
// **One decision, made at publish and recorded.** The publish plans each multi-disc game from the set
// index, the r-Roms set list and the CHDs noted absent (`chdSetPlan`), publishes the item, and records
// the ZIP's size by game (`chdSetKey`). The RomM listing reads that record, never the index, so a client
// is told the size of the ZIP the published item is, even after the index moved; a new index, or a CHD
// found not to be one (`noteChdSetAbsent`), changes the platform's publish fingerprint
// (`chdSetsToken`), and the next publish plans again.
//
// **What is not decided here**: the download limit and the archive.org switch are read when the CHDs
// are fetched, as for any download; a CHD that fails then is refused with the reason, and the game is
// published as its cue sheets and tracks again.

import { listedFromSources } from "./source-copies.ts";
import { LISTING } from "../edition.ts";
import { readShelf } from "../sources/source-plugins.ts";
import { sha1Hex } from "../sources/sha1.ts";
import { utf8Encode } from "../sources/bytes.ts";
import { jobLine } from "./job-line.ts";
import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer, itemFileUrl, type DiscImage } from "../providers/collections.ts";
import { BlobStore } from "../sources/blob.ts";
import { sheetStem } from "../sources/disc-files.ts";
import { givenUp, noteUnfetched, passedBy } from "../sources/remote-streams.ts";
import { trustedSets, type TrustedCopy } from "../sources/trusted.ts";
import { numberedDiscs, wholeSheet } from "../sources/whole-archive.ts";
import { zipBytes } from "../sources/zip-layout.ts";
import { ownerLimits } from "../limits.ts";
import { CHD_PLATFORMS, IMAGE_CHD_PLATFORMS, fetchChd, heldChd } from "./disc-chd.ts";
import { decidingFetches, decidingSources } from "./provider-options.ts";
import { jobLabel } from "./request.ts";
import { baseOf } from "../sources/names.ts";

/**
 * The platforms a multi-disc game's CHDs are zipped for Grout on: those Grout is listed a single disc's
 * CHD on (`CHD_PLATFORMS` less `IMAGE_CHD_PLATFORMS`), whose firmwares' cores ADR-0070 checked to read
 * the sets' CHDs, and to read a playlist of them.
 */
export const CHD_SET_PLATFORMS: ReadonlySet<string> = new Set([...CHD_PLATFORMS].filter((slug) => !IMAGE_CHD_PLATFORMS.has(slug)));

/** One disc of a game zipped as CHDs: the catalogue's sheet it stands for, and the trusted set's CHD. */
export interface ChdSetDisc {
  disc: number;
  /** The disc's cue sheet (or GDI) as the catalogue names it. */
  sheet: string;
  /** The sheet's SHA-1: what the fetched CHD is remembered by (`chdKey`), shared with Argosy's disc ticket. */
  sheetSha1: string;
  identifier: string;
  /** The CHD's path in its set. */
  path: string;
  size: number;
  /** Its CRC-32 as archive.org publishes it: the ZIP's header for it. */
  crc32: string;
}

/** What a publish reads once a platform to plan its games: the index's CHDs by name, and the trusted sets. */
export interface ChdSetSource {
  platformSlug: string;
  /** The index's CHDs by their file name without `.chd`, lower-cased. */
  byStem: ReadonlyMap<string, readonly DiscImage[]>;
  trusted: ReadonlySet<string>;
  host: Host;
}

/**
 * CHDs by their file name, by the list they came from. **A publish asks for them at every window of games**, and
 * naming PlayStation's 23,201 took 1.0 s each time (2026-12-25): most of its preparing, and on a busy Mac, with
 * windows cut to 25 games, 170 to 190 ms a game.
 */
const stemsOf = new WeakMap<readonly DiscImage[], ReadonlyMap<string, readonly DiscImage[]>>();

function chdsByStem(images: readonly DiscImage[]): ReadonlyMap<string, readonly DiscImage[]> {
  const made = stemsOf.get(images);
  if (made !== undefined) return made;
  const byStem = new Map<string, DiscImage[]>();
  for (const image of images) {
    if (!/\.chd$/i.test(image.name)) continue;
    const stem = baseOf(image.name).slice(0, -".chd".length).toLowerCase();
    const same = byStem.get(stem);
    if (same === undefined) byStem.set(stem, [image]);
    else same.push(image);
  }
  stemsOf.set(images, byStem);
  return byStem;
}

/** The platform's CHDs and trusted sets, or null when no game of it is zipped as CHDs now. */
export async function chdSetSource(host: Host, platformSlug: string): Promise<ChdSetSource | null> {
  if (!CHD_SET_PLATFORMS.has(platformSlug)) return null;
  // The set index is archive.org's: with that source off it is not consulted (as `discChd`).
  const enabled = await decidingSources(host);
  if (enabled !== undefined && !enabled.includes("archive_org")) return null;
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const images = await new CollectionIndexer(host.kv, { blobs }).allDiscImages(platformSlug, blobs).catch(() => []);
  const byStem = chdsByStem(images);
  if (byStem.size === 0) return null;
  return { platformSlug, byStem, trusted: await trustedSets(host, platformSlug), host };
}

/**
 * The game's discs as CHDs, or null when it keeps its cue sheets and tracks. Every file of the game is a
 * disc numbered from 1 with no gap, each disc one sheet with its tracks, and each disc's CHD is in a set
 * r-Roms names, **named exactly as the sheet** (as `discChd`), with a size and a CRC-32, and not noted
 * absent. A bonus disc or a second pressing filed with the game keeps the cue/track ZIP: the CHD ZIP
 * would leave it out.
 */
export async function chdSetPlan(source: ChdSetSource, game: { title: string; parts: ReadonlyArray<{ rom: string; sha1: string }> }): Promise<ChdSetDisc[] | null> {
  const discs = numberedDiscs(game.parts);
  if (discs.length < 2) return null;
  let files = 0;
  for (const [at, disc] of discs.entries()) {
    if (disc.disc !== at + 1 || disc.title === null) return null;
    files += disc.files.length;
  }
  if (files !== game.parts.length) return null;
  const plan: ChdSetDisc[] = [];
  for (const disc of discs) {
    const sheetName = wholeSheet(source.platformSlug, disc.files.map((file) => file.rom));
    const sheet = disc.files.find((file) => file.rom === sheetName);
    const sheetSha1 = sheet?.sha1.trim().toLowerCase() ?? "";
    // Without the sheet's checksum a CHD found wrong could not be noted absent, and would be chosen again.
    if (sheet === undefined || !/^[0-9a-f]{40}$/.test(sheetSha1)) return null;
    let chosen: DiscImage | null = null;
    for (const image of source.byStem.get(sheetStem(sheet.rom).toLowerCase()) ?? []) {
      if (!(image.size > 0) || image.crc32 === undefined || !/^[0-9a-f]{8}$/.test(image.crc32) || !source.trusted.has(image.identifier)) continue;
      if (chosen === null || image.published > chosen.published) chosen = image;
    }
    // Over the owner's download limit no job fetches it, so the game is not published as it (as `discChd`).
    if (chosen === null || !(await decidingFetches(source.host, source.platformSlug, chosen.size))) return null;
    if (await givenUp(source.host.kv, sheetSha1, itemFileUrl(chosen.identifier, chosen.name))) return null;
    plan.push({ disc: disc.disc, sheet: sheet.rom, sheetSha1, identifier: chosen.identifier, path: chosen.name, size: chosen.size, crc32: chosen.crc32! });
  }
  return plan;
}

/** The CHD's own file name: its path in its set without the folders. */
export function chdFileName(disc: Pick<ChdSetDisc, "path">): string {
  return baseOf(disc.path);
}

// ---------------------------------------------------------------------------------------------------
// The record the listing reads, and the fingerprint that republishes a platform

/** Where a game's published CHD ZIP is recorded, by platform and game id. */
export function chdSetKey(platformSlug: string, gameId: number): string {
  return `chd-set:v1:game:${platformSlug}:${gameId}`;
}

/** What is recorded of a game published as its CHDs: the ZIP's size, which the listing declares. */
export interface ChdSetRecord {
  size: number;
}

/**
 * Record (or, with null, forget) the CHD ZIP a game is published as. Written by the publish before the
 * item, and only when it changed, so an unchanged platform costs one read a multi-disc game.
 */
export async function recordChdSet(host: Host, platformSlug: string, gameId: number, record: ChdSetRecord | null): Promise<void> {
  const key = chdSetKey(platformSlug, gameId);
  const before = await host.kv.get(key);
  const after = record === null ? null : JSON.stringify(record);
  if (before === after) return;
  if (after === null) await host.kv.delete(key);
  else await host.kv.put(key, after);
}

/** The CHD ZIP a game is published as, or null when it is published as its catalogue's files. */
export async function publishedChdSet(host: Host, platformSlug: string, gameId: number): Promise<ChdSetRecord | null> {
  if (!CHD_SET_PLATFORMS.has(platformSlug)) return null;
  try {
    const record = JSON.parse((await host.kv.get(chdSetKey(platformSlug, gameId))) ?? "null") as ChdSetRecord | null;
    return record !== null && typeof record.size === "number" && record.size > 0 ? { size: record.size } : null;
  } catch {
    return null;
  }
}

/** Where a platform counts its CHDs found not to be one since its last plan. */
export function chdSetAbsentKey(platformSlug: string): string {
  return `chd-set:v1:absent:${platformSlug}`;
}

/** Note a zipped CHD found not to be one, so the platform is published again without it. */
export async function noteChdSetAbsent(host: Host, platformSlug: string): Promise<void> {
  const count = Number((await host.kv.get(chdSetAbsentKey(platformSlug))) ?? "0");
  await host.kv.put(chdSetAbsentKey(platformSlug), String((Number.isFinite(count) ? count : 0) + 1));
}

/**
 * What a platform's CHD ZIPs were planned from, for its publish fingerprint (`publishedSelection`): the
 * set index's build, the count of CHDs found wrong and the owner's download limit. Null on a platform with none, or with archive.org
 * off, which the fingerprint then says too. A new index or a CHD found wrong republishes the platform.
 */
export async function chdSetsToken(host: Host, platformSlug: string): Promise<string | null> {
  if (!CHD_SET_PLATFORMS.has(platformSlug)) return null;
  const enabled = await decidingSources(host);
  if (enabled !== undefined && !enabled.includes("archive_org")) return "off";
  const builtAt = await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).builtAt(platformSlug).catch(() => null);
  const absent = (await host.kv.get(chdSetAbsentKey(platformSlug))) ?? "0";
  // The sets a source plugin can fetch from now: a sign-in added there, or missing, changes which CHDs are listed.
  const reachable = LISTING ? `/${sha1Hex(utf8Encode(((await readShelf(host, platformSlug))?.trusted ?? []).join("|"))).slice(0, 8)}` : "";
  return `${builtAt ?? "none"}/${absent}/${(await ownerLimits(host)).download}${reachable}`;
}

// ---------------------------------------------------------------------------------------------------
// The item's resolve and its job

/** One disc of a game published as its CHDs, as the item's hints carry it (`chdSetHints`). */
export type ChdSetHint = Pick<ChdSetDisc, "disc" | "sheet" | "sheetSha1" | "identifier" | "path">;

/** A resolve of one part of a game published as its CHDs, from the item's hints. */
export interface ChdSetRequest {
  platformSlug: string;
  title: string;
  zipName: string;
  discs: readonly ChdSetHint[];
  /** The CHD parts in disc order, as laid out in the ZIP: name, size and CRC-32. */
  chds: ReadonlyArray<{ rom: string; size: number; crc32: string }>;
  /** The run of ZIP bytes the part is, or the disc it is (an index into `discs`). */
  part: { zipRun: number } | { disc: number };
}

function chosenOf(request: ChdSetRequest, at: number): DiscChdLike {
  const disc = request.discs[at]!;
  return { identifier: disc.identifier, name: disc.path, size: request.chds[at]!.size, url: itemFileUrl(disc.identifier, disc.path) };
}

type DiscChdLike = { identifier: string; name: string; size: number; url: string };

/** Why no job can fetch this disc's CHD now, or null: one rule for the resolve and the job it starts. */
async function noFetch(host: Host, request: ChdSetRequest, at: number): Promise<string | null> {
  const enabled = await decidingSources(host);
  if (enabled !== undefined && !enabled.includes("archive_org")) return "archive.org is off, and only it holds these CHDs";
  const chosen = chosenOf(request, at);
  const passed = await passedBy(host.kv, request.discs[at]!.sheetSha1, chosen.url);
  if (passed !== null) return `${chosen.name}: ${passed}`;
  if (!(await decidingFetches(host, request.platformSlug, chosen.size))) return `${chosen.name}: ${chosen.size} bytes is over the owner's download limit`;
  return null;
}

/**
 * The answer for one part: a run of the ZIP's bytes, written from the CHDs' names, sizes and CRC-32s,
 * or a disc's CHD once held. **The first run stands for the whole download**, as a cue/track set's does
 * (`setState`): it is pending until every disc's CHD is held, so Ether's stream never stops part-way for
 * a disc still downloading.
 */
export async function chdSetAnswer(host: Host, request: ChdSetRequest, deadlineAt: number = Date.now() + 5_000): Promise<object> {
  // **Refused when nothing can fetch a disc now**: pending would start the same job until the device gave
  // up, for a disc found wrong, a switched-off source or a disc over the owner's limit.
  const unfetchable = async (at: number): Promise<object | null> => {
    const why = await noFetch(host, request, at);
    return why === null ? null : { sources: [], reasons: [`${request.zipName}: ${why}`] };
  };
  if (LISTING) return await chdSetFromSources(host, request, deadlineAt);
  const held = async (at: number): Promise<TrustedCopy | null> => await heldChd(host, request.discs[at]!.sheetSha1, chosenOf(request, at));
  const pending = (reason: string): object => ({
    sources: [],
    pending: true,
    retryInMs: 5_000,
    job: "/ether/job/prepare-item",
    label: jobLabel(`Downloading the discs of ${request.title} as CHDs`),
    platformSlug: request.platformSlug,
    item: request.zipName,
    reasons: [reason],
  });
  if ("zipRun" in request.part) {
    if (request.part.zipRun === 0) {
      for (let at = 0; at < request.discs.length; at += 1) {
        if ((await held(at)) === null) return (await unfetchable(at)) ?? pending(`${request.zipName}: its discs' CHDs are being downloaded before the ZIP of them is streamed`);
      }
    }
    return await zipRunOf(host, request, request.part.zipRun);
  }
  const at = request.part.disc;
  if (request.discs[at] === undefined || request.chds[at] === undefined) return { sources: [], reasons: [`${request.zipName}: no disc ${at + 1} among its CHDs`] };
  const copy = await held(at);
  if (copy === null) return (await unfetchable(at)) ?? pending(`${chosenOf(request, at).name} is being downloaded`);
  return {
    sources: [
      {
        id: `chd-set:${request.discs[at]!.disc}`,
        origin: "listed",
        pattern: "download",
        mime: "application/octet-stream",
        size: copy.size,
        blobRef: copy.blob,
        label: `from a trusted r-Roms set, ${copy.origin}: disc ${request.discs[at]!.disc} as one CHD, matched by name, not by the catalogue's checksums`,
      },
    ],
    reasons: [],
  };
}

/** One run of the ZIP's own bytes. */
async function zipRunOf(host: Host, request: ChdSetRequest, run: number): Promise<object> {
  const bytes = zipBytes(request.zipName, request.chds.map((chd) => ({ rom: chd.rom, sha1: "", crc32: chd.crc32, size: chd.size })), run, true);
  if (bytes === null) return { sources: [], reasons: [`${request.zipName}: no run ${run} in the ZIP of its CHDs`] };
  const blobRef = await new BlobStore(host, LIBRARY_KEY).put(`zip-run:${request.zipName}:chd:${run}`, bytes);
  return { sources: [{ id: `zip:${run}`, origin: "structure", pattern: "download", mime: "application/zip", size: bytes.length, blobRef, label: "ZIP structure" }], reasons: [] };
}

/** {@link chdSetAnswer} with each disc's CHD streamed from a source plugin: the first run waits for them all. */
async function chdSetFromSources(host: Host, request: ChdSetRequest, deadlineAt: number): Promise<object> {
  const disc = async (at: number): Promise<{ sources: object[]; pending?: boolean }> => {
    const { sheet, sheetSha1, disc: number } = request.discs[at]!;
    const chosen = chosenOf(request, at);
    const passed = await passedBy(host.kv, sheetSha1, chosen.url);
    if (passed !== null) return { sources: [], reasons: [`${chosen.name}: ${passed}`] } as { sources: object[] };
    return (await listedFromSources(host, { platformSlug: request.platformSlug, title: sheetStem(sheet), part: { rom: sheet, sha1: sheetSha1, crc32: "", size: null }, what: "chd", size: chosen.size }, `chd-set:${number}`, request.zipName, deadlineAt, async (why) => {
      await noteUnfetched(host.kv, sheetSha1, chosen.url, why);
      if (await givenUp(host.kv, sheetSha1, chosen.url)) await noteChdSetAbsent(host, request.platformSlug);
    })) as { sources: object[]; pending?: boolean };
  };
  if (!("zipRun" in request.part)) return request.discs[request.part.disc] === undefined ? { sources: [], reasons: [`${request.zipName}: no such disc`] } : await disc(request.part.disc);
  if (request.part.zipRun > 0) return await zipRunOf(host, request, request.part.zipRun);
  // Every disc is asked for, so the source plugin gets them side by side.
  let waiting: object | null = null;
  for (let at = 0; at < request.discs.length; at += 1) {
    const answer = await disc(at);
    if (answer.pending === true) waiting ??= { ...answer, sources: [] };
    else if (answer.sources.length === 0) return answer;
  }
  return waiting ?? (await zipRunOf(host, request, 0));
}

/**
 * `prepare-item` for a game published as its CHDs: every disc's CHD fetched, **one disc a call** (a call
 * holds one of the plugin's instances while it runs), the next disc riding in the continuation. A CHD
 * found not to be one, gone, or failing again and again (`givenUp`), is noted absent and the platform's fingerprint moved, so the next publish
 * lists the game as its cue sheets and tracks again; the download meanwhile is refused with that reason.
 */
export async function prepareChdSet(host: Host, request: ChdSetRequest, next: number): Promise<{ done: true; progress: string } | { continueInMs: 0; continuation: { next: number }; progress: string }> {
  for (let at = Math.max(0, next); at < request.discs.length; at += 1) {
    const chosen = chosenOf(request, at);
    if ((await heldChd(host, request.discs[at]!.sheetSha1, chosen)) !== null) continue;
    const why = await noFetch(host, request, at);
    if (why !== null) return { done: true, progress: jobLine("unusable", `${request.title}: ${why}`) };
    const fetched = await fetchChd(host, request.title, request.discs[at]!.sheetSha1, chosen);
    if (fetched.absent) {
      await noteChdSetAbsent(host, request.platformSlug);
      return { done: true, progress: jobLine("unusable", fetched.note) };
    }
    // Not fetched: this job is started again by the next resolve, or refused there once it has waited.
    if (!fetched.held) return { done: true, progress: jobLine("unusable", `disc ${at + 1} of ${request.discs.length} · ${fetched.note}`) };
    if (at + 1 === request.discs.length) return { done: true, progress: jobLine("ready", fetched.note) };
    return { continueInMs: 0, continuation: { next: at + 1 }, progress: `Disc ${at + 1} of ${request.discs.length} is ready. ${fetched.note}` };
  }
  return { done: true, progress: jobLine("ready", `${request.title}: every disc's CHD is held`) };
}
