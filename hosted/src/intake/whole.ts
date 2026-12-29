// A set's own trusted archive, at the resolve and in the job (ADR-0059, ADR-0060, ADR-0062).
//
// `sources/whole-archive.ts` finds, fetches and remembers the archive. This module is what the
// resolve route calls: the answer for a whole-archive ticket, the job that fetches it, the debrid's
// copy offered ahead of it, and a disc's missing tracks taken from it.

import { fetchFromSources } from "../sources/source-plugins.ts";
import { listedFromSources } from "./source-copies.ts";
import { LISTING } from "../edition.ts";
import type { Prepared } from "./listed-copy.ts";
import { debridPassedBy, noteDebridOffered } from "../sources/debrid-offers.ts";
import type { Host } from "../host.ts";
import { KIND_KEY, LIBRARY_KEY } from "../library.ts";
import { isMinerva } from "../providers/minerva.ts";
import { loadProviders } from "../providers/registry.ts";
import { BlobStore, type CachedArchive } from "../sources/blob.ts";
import { releaseHolds } from "../sources/release-files.ts";
import { refusalInError } from "../sources/archive-account.ts";
import { noteRefusal } from "../sources/restricted.ts";
import { isGone, isOverLimit } from "../sources/retry-wait.ts";
import { IndexStore, readAdded, writeAdded, type AddedPart } from "../sources/store.ts";
import type { PlayableSource } from "../sources/verify.ts";
import {
  discArchive,
  discOfSet,
  discPlanKeyOf,
  fetchWhole,
  heldWhole,
  refusedKey,
  rememberRefused,
  wholeCandidate,
  wholeSheet,
  wholeState,
} from "../sources/whole-archive.ts";
import { WHOLE_SOURCE, readScope } from "../sources/ticket-scope.ts";
import { gameHints } from "./items.ts";
import { providerOptions } from "./provider-options.ts";
import { gameIdOf, jobLabel, requestTitle, safeJson } from "./request.ts";
import { VIEWER_FETCH_MS, fromUrl, rememberVerified, type Part } from "./resolve.ts";

/** A game's whole download must fit one Ether item's hints; past this many added files it is not tried. */
const MAX_ADDED_FILES = 120;

/**
 * Give a disc the tracks its cue sheet names and the catalogue lacks (ADR-0060): each is taken from
 * the disc's own ZIP in a set r-Roms names, measured as Ether extracts it (SHA-1, CRC-32, size),
 * remembered as a verified file of the game, and added to the game's stored and published files.
 * All or none: a track the archive lacks, or a file list too long for an item, leaves the game as it
 * was and answers why.
 *
 * The added tracks are trusted, not proved: their checksums are the trusted copy's own. The waiting
 * download sees the new list at its next retry, because Ether reads the item again on each
 * (`loadAuthorized`, `kindresolver.go`).
 */
export async function completeDisc(
  ctx: { host: Host; body: string; keepAlive?: () => Promise<void> | void },
  disc: { platformSlug: string; title: string; gameId: number; sheet: string; absent: readonly string[]; files: readonly Part[] },
): Promise<{ parts: AddedPart[]; note: string } | string> {
  if (disc.absent.length > MAX_ADDED_FILES) return `it names ${disc.absent.length} files the catalogue lacks, more than one item can describe`;
  const candidate = await discArchive(ctx.host, { platformSlug: disc.platformSlug, title: disc.title, sheet: disc.sheet });
  if (candidate === null) return `no trusted set's archive of this disc is in the ${disc.platformSlug} index`;
  const blobs = new BlobStore(ctx.host, LIBRARY_KEY);
  const origin = `${candidate.identifier}/${candidate.name}`;
  const archive = LISTING
    ? await archiveFromSources(ctx.host, disc)
    : await blobs.archiveForChecking(candidate.url, candidate.name.slice(candidate.name.lastIndexOf("/") + 1));
  if (typeof archive === "string") return `${origin}: ${archive}`;
  const byName = new Map(archive.members.map((member) => [member.name.slice(member.name.lastIndexOf("/") + 1).toLowerCase(), member]));
  const lacking = disc.absent.filter((name) => !byName.has(name.toLowerCase()));
  if (lacking.length > 0) return `${origin} lacks ${lacking.length} of them too (${lacking[0]})`;
  const parts: AddedPart[] = [];
  const at = new Date().toISOString();
  for (const name of disc.absent) {
    const extracted = await blobs.extract(archive.blob, byName.get(name.toLowerCase())!);
    await rememberVerified(ctx.host.kv, extracted.sha1, { blob: extracted.ref, size: extracted.size, at, ...fromUrl(candidate.url) });
    parts.push({ rom: name, size: extracted.size, sha1: extracted.sha1.toLowerCase(), crc32: extracted.crc32.toLowerCase() });
    await ctx.keepAlive?.();
  }
  // Stored first, then read back through the catalogue, so the published item is exactly what the
  // listing and the next publish pass will compute.
  const earlier = (await readAdded(ctx.host.kv, disc.platformSlug))[String(disc.gameId)] ?? [];
  const merged = [...earlier.filter((part) => !parts.some((added) => added.rom.toLowerCase() === part.rom.toLowerCase())), ...parts];
  await writeAdded(ctx.host.kv, disc.platformSlug, disc.gameId, merged);
  const game = await new IndexStore(ctx.host.kv, ctx.host).gameById(disc.platformSlug, disc.gameId);
  const hints = game === null ? null : gameHints(disc.platformSlug, game);
  const item = (safeJson(ctx.body) as { item?: Record<string, unknown> } | null)?.item;
  if (game === null || hints === null || hints.parts.length === 0 || item === undefined) {
    await writeAdded(ctx.host.kv, disc.platformSlug, disc.gameId, earlier);
    return game === null || item === undefined
      ? "the game is not in the stored catalogue under the id its item carries"
      : `with its ${parts.length} missing files the set no longer fits one item's file list`;
  }
  const { sortTitle: _sortTitle, ...published } = item;
  const size = game.parts.reduce((sum, part) => sum + (part.size ?? 0), 0);
  await ctx.host.kinds.upsert(KIND_KEY, [
    { ...published, hints, fields: { ...((published.fields as Record<string, unknown> | undefined) ?? {}), size } } as unknown as Parameters<Host["kinds"]["upsert"]>[1][number],
  ]);
  return {
    parts,
    note:
      `${disc.sheet}: ${parts.length} file${parts.length === 1 ? "" : "s"} its sheet names taken from ${origin}, ` +
      "trusted by set and name; the game's files now include them",
  };
}

/** The disc's own archive, put in this plugin's cache by a source plugin, with its members; or why not. */
async function archiveFromSources(host: Host, disc: { platformSlug: string; title: string; sheet: string; files: readonly Part[] }): Promise<Pick<CachedArchive, "blob" | "members"> | string> {
  const part = disc.files.find((file) => file.rom === disc.sheet);
  if (part === undefined) return "the disc has no such sheet";
  const got = await fetchFromSources(host, { platformSlug: disc.platformSlug, title: disc.title, part, what: "whole" }, Date.now() + SOURCE_ARCHIVE_MS);
  return "reason" in got ? got.reason : { blob: got.ref, members: await host.archive.list(got.ref) };
}

/** How long a job waits for a source plugin to have a disc's archive. */
const SOURCE_ARCHIVE_MS = 4 * 60_000;

/**
 * A set's whole archive from a trusted set, by a source-scoped ticket (ADR-0059): the remembered copy
 * at once, otherwise pending while `prepare-item` fetches it. Ether opens only the source with the
 * ticket's id, so this answer is the whole download and the set's ZIP parts are not involved.
 */
export async function wholeSource(
  host: Host,
  body: unknown,
  hints: { platformSlug: string; zipName?: string; files: Part[] },
  deadlineAt: number = Date.now() + 5_000,
  /** The set's own title when it is one disc of the item (ADR-0062); the item's otherwise. */
  setTitle?: string,
): Promise<object> {
  const scoped = await wholeAnswer(host, body, hints, deadlineAt, setTitle);
  // Ether opens only the source whose id is the ticket's, so a disc's answer carries its own scope.
  const id = (body as { source?: unknown } | null)?.source;
  const sources = (scoped as { sources?: Array<Record<string, unknown>> }).sources;
  const scope = readScope(id);
  if (typeof id === "string" && scope.kind === "whole" && scope.disc !== null && Array.isArray(sources)) {
    return { ...scoped, sources: sources.map((source) => ({ ...source, id })) };
  }
  return scoped;
}

async function wholeAnswer(
  host: Host,
  body: unknown,
  hints: { platformSlug: string; zipName?: string; files: Part[] },
  deadlineAt: number,
  setTitle?: string,
): Promise<object> {
  const title = setTitle ?? requestTitle(body);
  const setName = hints.zipName ?? title;
  const state = await wholeState(host, { platformSlug: hints.platformSlug, setName, title, roms: hints.files.map((file) => file.rom) });
  if (state.kind === "held") {
    const held = state.copy;
    return {
      sources: [
        {
          id: WHOLE_SOURCE,
          origin: "whole",
          pattern: "download",
          mime: "application/zip",
          size: held.size,
          blobRef: held.blob,
          label: `from a trusted r-Roms set, ${held.origin}; the disc's own archive, matched by name, not by the catalogue's checksums`,
        },
      ],
      reasons: [`${held.origin} is served whole on a confident name match: r-Roms names its set (ADR-0059)`],
    };
  }
  // **The debrid's copy of the same ZIP before archive.org's** (ADR-0059): Minerva carries the Redump
  // sets as torrents, and one the debrid holds streams at once, where archive.org's copy is fetched
  // first at its rate (1.4 MB/s, measured 2026-11-29).
  if (state.kind === "refused") return { sources: [], reasons: [`${setName}: its own archive was refused (${state.why})`] };
  if (LISTING) {
    const sheet = wholeSheet(hints.platformSlug, hints.files.map((file) => file.rom));
    const part = hints.files.find((file) => file.rom === sheet);
    if (state.kind !== "candidate" || part === undefined) return { sources: [], reasons: [`${setName}: no archive of this disc is listed now`] };
    const size = setTitle === undefined ? {} : { size: state.candidate.size };
    return await listedFromSources(host, { platformSlug: hints.platformSlug, title, part, what: "whole", ...size }, WHOLE_SOURCE, state.candidate.name.replace(/^.*\//, ""), deadlineAt, async (why) => {
      await rememberRefused(host, hints.platformSlug, setName, why, true);
      const gameId = setTitle === undefined ? null : gameIdOf(body);
      if (gameId !== null) await host.kv.delete(discPlanKeyOf(hints.platformSlug, gameId));
    });
  }
  // Not for one disc of a game (`setTitle`): its entry declares archive.org's size, Argosy refuses a
  // ZIP smaller than declared, and nothing says Minerva's copy is the same size.
  const fromDebrid = setTitle !== undefined ? null : await debridWhole(host, hints, title, setName, deadlineAt).catch(() => null);
  const candidate = state.kind === "candidate" ? state.candidate : null;
  if (candidate === null) {
    return fromDebrid ?? { sources: [], reasons: [`${setName}: no trusted set's archive of this disc is in the ${hints.platformSlug} index now`] };
  }
  // **The debrid's copy beside the pending job** (ether#853): Ether tries the release, marked
  // cached-only, and starts the job only when the debrid turns out not to hold it, so a record of
  // the debrid's files that has gone stale costs this request nothing but the check.
  return {
    sources: fromDebrid === null ? [] : fromDebrid.sources,
    pending: true,
    retryInMs: 5_000,
    job: "/ether/job/prepare-item",
    label: jobLabel(`Downloading ${setName}'s own archive`),
    platformSlug: hints.platformSlug,
    item: setName,
    reasons: [`${setName}: ${candidate.identifier}/${candidate.name} (${candidate.size} bytes) is being fetched to serve whole`],
  };
}

/**
 * The disc's ZIP from Minerva, when the operator's debrid holds the torrent and lists the file.
 *
 * A source-scoped ticket has no failover, so an offer that fails to open would fail every request
 * the same way: an ask soon after an offer passes the debrid by (`debridPassedBy`), and archive.org's
 * copy is fetched instead.
 */
async function debridWhole(
  host: Host,
  hints: { platformSlug: string; files: Part[] },
  title: string,
  setName: string,
  deadlineAt: number,
): Promise<{ sources: PlayableSource[]; reasons: string[] } | null> {
  const sheet = wholeSheet(hints.platformSlug, hints.files.map((file) => file.rom));
  if (sheet === null || Date.now() + VIEWER_FETCH_MS >= deadlineAt) return null;
  const minerva = loadProviders(host, await providerOptions(host)).providers.find(isMinerva);
  if (minerva === undefined) return null;
  const offerKey = `whole:${hints.platformSlug}:${setName}`;
  const passed = await debridPassedBy(host, offerKey, Date.now(), { platform: hints.platformSlug, sample: setName });
  if (passed !== null) {
    console.log(`[whole] ${setName}: ${passed}, so archive.org's is fetched`);
    return null;
  }
  const source = await minerva.discArchive({ title, sheet, platformSlug: hints.platformSlug }, { deadlineAt: deadlineAt - VIEWER_FETCH_MS, fetch: false });
  const named = source?.release;
  if (source === null || named === undefined || !named.infoHash || !named.file) return null;
  const check = await releaseHolds(host, { infoHash: named.infoHash, magnet: named.magnet, file: named.file, ...(named.fileCount !== undefined ? { fileCount: named.fileCount } : {}) });
  if (!(check.checked && check.cached && check.listed)) {
    console.log(`[whole] ${setName}: ${named.file} not from the debrid (${!check.checked ? "unchecked" : !check.cached ? "not held" : "held, file not listed"})`);
    return null;
  }
  await noteDebridOffered(host, offerKey);
  return {
    sources: [{ ...source, id: WHOLE_SOURCE, origin: "whole", release: { ...named, cachedOnly: true } }],
    reasons: [`${named.file}: the disc's own archive from Minerva, which the operator's debrid holds; served whole on a confident name match (ADR-0059)`],
  };
}

/**
 * `prepare-item` for a whole-archive scope: fetch the set's own trusted archive, or one disc's
 * (ADR-0059, ADR-0062). Answers the job's progress line.
 */
export async function prepareWhole(
  ctx: { host: Host; body: string },
  scope: { disc: number | null },
  set: { platformSlug: string; title: string; zipName?: string; files: Part[] },
): Promise<Prepared> {
  const { platformSlug, title } = set;
  // **A set's whole trusted archive**: one download, no file of it checked or extracted. For a
  // disc scope the set is that one disc of the game.
  const discSet = scope.disc === null ? null : discOfSet(set.files, scope.disc);
  if (scope.disc !== null && discSet === null) return { ready: false, note: `${title}: no such disc with one sheet` };
  const setName = discSet?.title ?? set.zipName ?? title;
  const setFiles = discSet?.files ?? set.files;
  if ((await heldWhole(ctx.host, platformSlug, setName)) !== null) return { ready: true, note: `${setName}: its archive is already held` };
  const candidate = await wholeCandidate(ctx.host, { platformSlug, title: discSet?.title ?? title, roms: setFiles.map((file) => file.rom) });
  if (candidate === null) return { ready: false, note: `${setName}: no trusted set's archive of this disc is in the ${platformSlug} index` };
  let failed = false;
  let refused = false;
  const fetched = await fetchWhole(ctx.host, platformSlug, setName, candidate, setFiles, discSet !== null).catch(async (caught: unknown) => {
    failed = !isGone(caught) && !isOverLimit(caught);
    // **A 401 or 403 says the item needs an account** (`sources/restricted.ts`): noted, so with none
    // saved the next decision passes the archive by instead of fetching into the same refusal.
    refused = refusalInError(caught) !== null;
    await noteRefusal(ctx.host.kv, candidate.url, caught);
    return `${candidate.identifier}/${candidate.name}: ${caught instanceof Error ? caught.message : String(caught)}`;
  });
  const note = typeof fetched === "string" ? fetched : fetched.note;
  if (typeof fetched !== "string") {
    await ctx.host.kv.delete(refusedKey(platformSlug, setName));
  } else {
    // **Remembered, so the resolve stops answering "being fetched"** (`rememberRefused`): a set's next
    // request is its built ZIP. A disc has no built ZIP behind it (ADR-0062), so its game's disc entries,
    // planned on this archive, are forgotten with it: the next listing plans the game again without it.
    const passed = await rememberRefused(ctx.host, platformSlug, setName, fetched, failed).catch(() => false);
    const gameId = discSet !== null && (passed || refused) ? gameIdOf(safeJson(ctx.body)) : null;
    if (gameId !== null) await ctx.host.kv.delete(discPlanKeyOf(platformSlug, gameId));
  }
  console.log(`[whole] ${setName}: ${note}`);
  return { ready: typeof fetched !== "string", note };
}
