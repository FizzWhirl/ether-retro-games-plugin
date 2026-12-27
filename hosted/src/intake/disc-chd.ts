// A disc game listed and served as one CHD from a trusted Redump CHD set (ADR-0070, amended
// 2026-12-17).
//
// A single-disc game the catalogue holds as a cue sheet and its tracks is listed as a set's ZIP and
// served as a trusted set's ZIP of the disc (ADR-0059) or one the plugin builds (ADR-0016). r-Roms
// names Redump CHD sets beside those ZIPs: one file a disc, smaller (Rayman (USA): 324.6 MB against
// the ZIP's 504.1 MB), and nothing for a client to unpack. Where such a set holds the disc, the game
// is a game of one file: listed as that CHD and served as it, whole.
//
// **The decision** (`discChd`) is made from local state only, like the listed copy's
// (`intake/listed-copy.ts`), so the listing, the ticket and its job make the same one: the platform
// is one whose clients' usual cores are checked to read the set's CHD (`CHD_PLATFORMS`); the game is
// one disc with one cue sheet (`wholeSheet`); the index files a CHD under that disc's name
// (`discImages`) in a set r-Roms names; its name is exactly the sheet's, the CHD set's convention;
// it was not fetched and found not to be a CHD, nor failing to be fetched just now (`passedBy`); and the owner's download limit lets
// a job fetch it.
//
// **Trusted, not proved.** The catalogue's checksums are the tracks', and a CHD's own SHA-1 is no
// file's, so the copy is trusted as ADR-0049 trusts a set's archive: r-Roms names its set, and its
// name is the release's. The one check after the fetch is free: its size is the index's and its first
// bytes are a CHD's tag. A copy that fails it is noted absent, so the game is listed as its ZIP again.

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { jobFetches } from "../limits.ts";
import { CollectionIndexer, itemFileUrl, wantedKeys } from "../providers/collections.ts";
import { BlobStore } from "../sources/blob.ts";
import { toBytes, utf8Decode } from "../sources/bytes.ts";
import { sheetStem } from "../sources/disc-files.ts";
import { noteKept } from "../sources/discard.ts";
import { forgetUnfetched, givenUp, noteAbsent, noteUnfetched, passedBy } from "../sources/remote-streams.ts";
import { beyondAccount, noteRefusal } from "../sources/restricted.ts";
import { CHD_SOURCE } from "../sources/ticket-scope.ts";
import { trustedKey, trustedSets, type TrustedCopy } from "../sources/trusted.ts";
import { wholeSheet } from "../sources/whole-archive.ts";
import { providerOptions } from "./provider-options.ts";
import { jobLabel } from "./request.ts";
import { baseOf } from "../sources/names.ts";

/**
 * The platforms a disc game may be listed as a CHD on: those whose clients' usual cores are checked,
 * in their source, to read the trusted set's CHD (ADR-0070, amended 2026-12-17, which records each
 * check and what another platform needs before it is added here).
 */
export const CHD_PLATFORMS: ReadonlySet<string> = new Set(["psx", "saturn", "dc", "turbografx-cd", "neo-geo-cd", "3do", "psp"]);

/**
 * The CHD platforms whose disc is one image, not a cue sheet and its tracks: a game of one `.iso` is
 * listed as the CHD named as that ISO (PSP's Redump CHD sets, made with `chdman createdvd`; ADR-0070,
 * amended 2026-12-18). Only to Argosy (`listedArchives`): which PPSSPP a Grout firmware ships is not in
 * Grout's source, and PPSSPP reads a zstd CHD only from 1.17.1.
 */
export const IMAGE_CHD_PLATFORMS: ReadonlySet<string> = new Set(["psp"]);

/**
 * The file a disc's CHD stands for, by whose name it is found and by whose SHA-1 it is remembered: the
 * disc's one cue sheet (`wholeSheet`), or on an `IMAGE_CHD_PLATFORMS` platform a game's one ISO.
 */
export function chdStandIn<T extends { rom: string }>(platformSlug: string, files: readonly T[]): T | null {
  if (IMAGE_CHD_PLATFORMS.has(platformSlug)) return files.length === 1 && /\.iso$/i.test(files[0]!.rom) ? files[0]! : null;
  const sheet = wholeSheet(platformSlug, files.map((file) => file.rom));
  return files.find((file) => file.rom === sheet) ?? null;
}

/** A trusted set's CHD a disc game is listed and served as. */
export interface DiscChd {
  identifier: string;
  /** Its path in the set, as the index holds it. */
  name: string;
  url: string;
  /** Its size as the index holds it: what the listing declares. */
  size: number;
}

/** A disc game as the decision reads it: its platform, its title and its catalogued files. */
export interface DiscGame {
  platformSlug: string;
  title: string;
  files: ReadonlyArray<{ rom: string; sha1: string }>;
}

/** The tag every CHD begins with (MAME's `chd.h`). */
const CHD_TAG = "MComprHD";

/** The trusted set's CHD this game is listed and served as, or null when it keeps its ZIP. */
export async function discChd(host: Host, game: DiscGame): Promise<DiscChd | null> {
  const chosen = await chooseChd(host, game);
  return chosen === null || "why" in chosen ? null : chosen;
}

/** {@link discChd}, or why the CHD that would be it is passed by now. */
async function chooseChd(host: Host, game: DiscGame): Promise<DiscChd | { why: string } | null> {
  if (!CHD_PLATFORMS.has(game.platformSlug)) return null;
  const standIn = chdStandIn(game.platformSlug, game.files);
  const sheet = standIn?.rom ?? null;
  const sheetSha1 = standIn?.sha1.trim().toLowerCase() ?? "";
  // Without the sheet's checksum a CHD found wrong could not be noted absent, and would be chosen again.
  if (sheet === null || !/^[0-9a-f]{40}$/.test(sheetSha1)) return null;
  // The set index is archive.org's: with that source off it is not consulted.
  const { enabled } = await providerOptions(host);
  if (enabled !== undefined && !enabled.includes("archive_org")) return null;
  // The sheet's name, or the ISO's, without its extension.
  const stem = (IMAGE_CHD_PLATFORMS.has(game.platformSlug) ? sheet.replace(/\.iso$/i, "") : sheetStem(sheet)).toLowerCase();
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const indexer = new CollectionIndexer(host.kv, { blobs });
  let trusted: ReadonlySet<string> | null = null;
  let chosen: { identifier: string; name: string; size: number; published: string } | null = null;
  for (const key of wantedKeys(game.title, sheet)) {
    for (const image of await indexer.discImages(game.platformSlug, key, blobs).catch(() => [])) {
      // **Exactly the release's name**: a Redump CHD set names each disc as Redump does, so a preview,
      // a hack or another region under the same title is never it.
      if (baseOf(image.name).replace(/\.chd$/i, "").toLowerCase() !== stem || !(image.size > 0)) continue;
      trusted ??= await trustedSets(host, game.platformSlug);
      if (!trusted.has(image.identifier)) continue;
      // An item only signed-in users may download, with no account saved: a job's fetch would end in
      // a 401 on every retry while the device waits, so another set's CHD, or the game's files, instead.
      if (await beyondAccount(host, image.identifier)) continue;
      if (chosen === null || image.published > chosen.published) chosen = image;
    }
    if (chosen !== null) break;
  }
  if (chosen === null) return null;
  const url = itemFileUrl(chosen.identifier, chosen.name);
  // **Never another set's CHD in its place**: a download already asked for was told this one's size.
  const passed = await passedBy(host.kv, sheetSha1, url);
  if (passed !== null) return { why: `${originOf(chosen)}: ${passed}` };
  // Over the owner's download limit no job fetches it, so it is not listed.
  if (!(await jobFetches(host, chosen.size))) return null;
  return { identifier: chosen.identifier, name: chosen.name, url, size: chosen.size };
}

/** The CHD as the listing names it: its own file name, without its set's folders, and its size. */
export function listedChd(chd: DiscChd): { name: string; size: number; chd: true } {
  return { name: baseOf(chd.name), size: chd.size, chd: true };
}

/** Where a game's CHD is remembered once fetched, by its sheet's SHA-1: under the trusted prefix, so it is kept. */
export function chdKey(sheetSha1: string): string {
  return `${trustedKey("")}chd:${sheetSha1.trim().toLowerCase()}`;
}

/**
 * The remembered CHD when it is still the one chosen, read one byte before it is believed. Shared by a
 * disc's own ticket and a multi-disc game's CHDs zipped for Grout (`intake/chd-set.ts`), so a disc is
 * fetched once for both.
 */
export async function heldChd(host: Host, sheetSha1: string, chosen: Pick<DiscChd, "identifier" | "name" | "size">): Promise<TrustedCopy | null> {
  let copy: TrustedCopy | null = null;
  try {
    const raw = await host.kv.get(chdKey(sheetSha1));
    copy = raw === null ? null : (JSON.parse(raw) as TrustedCopy);
  } catch {
    copy = null;
  }
  if (copy === null || typeof copy.blob !== "string" || typeof copy.size !== "number") return null;
  // Another CHD chosen since (the index or the trusted sets changed): fetched anew.
  if (copy.origin !== originOf(chosen) || copy.size !== chosen.size) return null;
  try {
    if (toBytes(await host.cache.read(copy.blob, { offset: 0, length: 1 })).length > 0) return copy;
  } catch {
    // Evicted: forgotten below, and fetched again by the job.
  }
  await host.kv.delete(chdKey(sheetSha1));
  return null;
}

/** A game's catalogued files and title, as a ticket's hints and request carry them. */
export interface ChdRequest {
  platformSlug: string;
  title: string;
  files: ReadonlyArray<{ rom: string; sha1: string }>;
}

/**
 * The answer for a CHD ticket: the CHD whole, at the size the listing declared. Ether opens only the
 * source with the ticket's id, so no other copy of the game can answer it: the held copy at once,
 * else pending while `prepare-item` fetches it, else a refusal that says the listing changed.
 */
export async function chdSource(
  host: Host,
  game: ChdRequest,
  /** The ticket's own source id: `chd`, or `chd:<disc>` for one disc of a game (ADR-0062). */
  id: string = CHD_SOURCE,
): Promise<object> {
  const chosen = await chooseChd(host, game);
  if (chosen === null || "why" in chosen) {
    const why = chosen === null ? "no trusted set's CHD is this disc now" : chosen.why;
    return { sources: [], reasons: [`${game.title}: ${why}, so it is listed as its files again; sync the library to download it`] };
  }
  const held = await heldChd(host, sheetSha1Of(game), chosen);
  if (held !== null) {
    return {
      sources: [
        {
          id,
          origin: "listed",
          pattern: "download",
          mime: "application/octet-stream",
          size: held.size,
          blobRef: held.blob,
          label: `from a trusted r-Roms set, ${held.origin}, whole: the disc as one CHD, matched by name, not by the catalogue's checksums`,
        },
      ],
      reasons: [`${held.origin} is served whole as listed: r-Roms names its set and its name is the disc's (ADR-0070)`],
    };
  }
  return {
    sources: [],
    pending: true,
    retryInMs: 5_000,
    job: "/ether/job/prepare-item",
    label: jobLabel(`Downloading ${baseOf(chosen.name)}, the listed copy of ${game.title}`),
    platformSlug: game.platformSlug,
    item: baseOf(chosen.name),
    reasons: [`${originOf(chosen)} (${chosen.size} bytes) is being fetched to serve whole`],
  };
}

/**
 * `prepare-item` for a CHD ticket: fetch the CHD and keep it when it is one, at the index's size. One
 * that is not is noted absent and discarded, so the decision passes it by and the game is listed as
 * its ZIP again from the next listing. `passed` says the CHD is passed by now.
 */
export async function prepareChd(host: Host, game: ChdRequest): Promise<{ note: string; ready: boolean; passed: boolean }> {
  const chosen = await chooseChd(host, game);
  if (chosen === null) return { ready: false, note: `${game.title}: no trusted set's CHD is this disc now`, passed: true };
  if ("why" in chosen) return { ready: false, note: chosen.why, passed: true };
  const { note, held } = await fetchChd(host, game.title, sheetSha1Of(game), chosen);
  return { ready: held, note, passed: (await passedBy(host.kv, sheetSha1Of(game), chosen.url)) !== null };
}

/**
 * Fetch a disc's CHD and keep it, by its sheet's SHA-1, when it is one at the index's size; one that is
 * not, or is gone from its address, is noted absent (`absent`). One that could not be fetched is noted
 * too (`noteUnfetched`): tried again at once, then passed by for a wait that grows. The note says
 * what was done.
 */
export async function fetchChd(host: Host, title: string, sheetSha1: string, chosen: DiscChd): Promise<{ note: string; held: boolean; absent: boolean }> {
  const origin = originOf(chosen);
  if ((await heldChd(host, sheetSha1, chosen)) !== null) return { note: `${origin}: already held`, held: true, absent: false };
  const blobs = new BlobStore(host, LIBRARY_KEY);
  let fetched: { blob: string; size: number };
  let header: Uint8Array;
  try {
    fetched = await blobs.fetch(chosen.url, baseOf(chosen.name));
    header = toBytes(await host.cache.read(fetched.blob, { offset: 0, length: 32 }));
  } catch (caught) {
    // A refusal teaches that the item needs an account, so with none the next decision passes it by.
    await noteRefusal(host.kv, chosen.url, caught);
    const gone = await noteUnfetched(host.kv, sheetSha1, chosen.url, caught);
    const note = `${origin}: ${caught instanceof Error ? caught.message : String(caught)}`;
    console.log(`[chd] ${title}: ${note}`);
    return { note, held: false, absent: gone || (await givenUp(host.kv, sheetSha1, chosen.url)) };
  }
  const why =
    fetched.size !== chosen.size
      ? `its ${fetched.size} bytes are not the ${chosen.size} the index lists`
      : utf8Decode(header.subarray(0, 8)) !== CHD_TAG
        ? "it does not begin with a CHD's tag"
        : null;
  if (why !== null) {
    await noteAbsent(host.kv, sheetSha1, chosen.url);
    await blobs.discard([fetched.blob], "a trusted set's CHD that is not one").catch(() => []);
    const note = `${origin}: ${why}; noted absent, so ${title} is listed as its files again`;
    console.log(`[chd] ${title}: ${note}`);
    return { note, held: false, absent: true };
  }
  const copy: TrustedCopy = { blob: fetched.blob, size: fetched.size, name: baseOf(chosen.name), mime: "application/octet-stream", origin, at: new Date().toISOString() };
  await host.kv.put(chdKey(sheetSha1), JSON.stringify(copy));
  await forgetUnfetched(host.kv, sheetSha1, chosen.url);
  noteKept(copy.blob);
  const note = `${origin}: ${fetched.size} bytes, a CHD${codecsOf(header)}, served whole as listed`;
  console.log(`[chd] ${title}: ${note}`);
  return { note, held: true, absent: false };
}

/** A CHD version 5 header's compressors (offset 16, four tags of four bytes), for the job's line. */
function codecsOf(header: Uint8Array): string {
  if (header.length < 32 || new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(12) !== 5) return "";
  const tags: string[] = [];
  for (let at = 16; at < 32; at += 4) {
    const tag = utf8Decode(header.subarray(at, at + 4));
    if (/^[a-z0-9]{4}$/.test(tag)) tags.push(tag);
  }
  return tags.length === 0 ? "" : ` (v5, ${tags.join(", ")})`;
}

function sheetSha1Of(game: ChdRequest): string {
  return chdStandIn(game.platformSlug, game.files)?.sha1.trim().toLowerCase() ?? "";
}

function originOf(chd: Pick<DiscChd, "identifier" | "name">): string {
  return `${chd.identifier}/${chd.name}`;
}
