// Runtime features provided by the Marketplace build.
import type { PrebuiltIndex } from "../sources/prebuilt.ts";
import type { PlatformMeta } from "../sources/store.ts";
import type { BlobStore } from "../sources/blob.ts";
import type { FileIndex, Part, ResolveOptions, ResolveRequest, ResolveResponse, VerifiedBlob } from "../intake/resolve.ts";
import type { PlaybackProvider } from "../providers/registry.ts";
import { acquire, type Expected, type PlayableSource } from "../sources/verify.ts";
import { safeJson } from "../intake/request.ts";
import type { Host } from "../host.ts";
import { json, type Response } from "../http.ts";
import { base64Decode, utf8Decode } from "../sources/bytes.ts";
import { forgetNoSource, noSourceKey, rememberNoSource } from "../intake/no-source.ts";
import { askAhead, debridCopy, fetchFromSourcePlugins, foundNoneLately, fromSourcePlugins, JOB_SEARCH_MS, noteOffer, searchCopies, StillPreparing, wantedNow, yetToAnswer } from "../intake/source-plugins.ts";
import { ArchiveOrgProvider } from "../providers/archiveorg.ts";
import { serveMembers } from "./members-library.ts";
import { eachArchive, livePlaces, passPlaces, placesIndex } from "./places.ts";
import { debridAnswer, decideCopy, heldQuicker, listedCopySource, prepareListedCopy, type ListedDecision } from "../intake/listed-copy.ts";
import { currentSources, indexerChoice, type PlayHints } from "../intake/play.ts";

export function catalogueBody(response: { status: number; body: string; bodyBase64?: string }, url: string): string {
  if (response.status >= 400) throw new Error(`${url} answered ${response.status}`);
  const body = response.bodyBase64 === undefined ? response.body : utf8Decode(base64Decode(response.bodyBase64));
  if (body.length > 32 * 1024 * 1024) throw new Error("The catalogue list is too large");
  return body;
}

export { firmware, firmwareIdentifiers, firmwareByPlatform, firmwareContent } from "./marketplace-firmware.ts";

/** What the shared index reader and builder ask of sources only a source plugin has. */
export const TOSEC_ISO_FOLDERS = {};

function noCopy() { return { sources: [], reasons: ["No copy is available for this download"] }; }
export async function resolveMarketplace(
  host: Host,
  blobs: BlobStore,
  providers: readonly PlaybackProvider[],
  request: ResolveRequest,
  part: Part,
  expected: Expected,
  options: ResolveOptions,
  mime: string,
  proof: string,
  held: () => Promise<ResolveResponse | null>,
  remember: (proof: string, record: VerifiedBlob) => Promise<void>,
  /** This plugin's own ways to get the file, from where `index` says it is and by a search of its own. */
  own: (index: FileIndex, search: boolean) => Promise<ResolveResponse>,
): Promise<ResolveResponse> {
  const ready = await held();
  if (ready !== null) return ready;
  const provider = providers.find((entry) => entry.key === "tic80" && entry.covers?.(request.platformSlug ?? ""));
  const limit = options.downloadLimit ?? Number.POSITIVE_INFINITY;
  if (provider?.verified === undefined) {
    if (request.platformSlug === undefined || request.platformSlug === "tic-80") return noCopy();
    const wanted = { platformSlug: request.platformSlug, title: request.title, part };
    const { skip } = await indexerChoice(host);
    // A game listed as a set's own archive, with no checked file to play in its place: that archive, as the play answers it.
    const listed = options.streams === true ? await decideCopy(host, wanted) : null;
    if (listed?.kind === "quicker" && listed.archive.proven === null) {
      const { ready, note } = await prepareListedCopy(host, wanted);
      if (ready) return (await listedCopySource(host, wanted)) as ResolveResponse;
      console.log(`[listed] ${request.title}: ${note}`);
    }
    const one = options.streams === true;
    const asked = one ? await wantedNow(host, wanted) : { ...wanted, set: request.siblings ?? [part.rom] };
    const found = await searchCopies(host, asked, skip, JOB_SEARCH_MS);
    const placed: string[] = [];
    // A file too large to download is streamed, so archive.org has to say itself that it is the one.
    const archive = providers.find((entry): entry is ArchiveOrgProvider => entry instanceof ArchiveOrgProvider);
    const published = async (identifier: string, name: string, sha1: string): Promise<boolean> =>
      (await archive?.files(identifier).catch(() => []))?.some((file) => file.name === name && file.sha1?.toLowerCase() === sha1.toLowerCase()) === true;
    for (const places of eachArchive(await livePlaces(host, found.places, part))) {
      const answer = await own(placesIndex(places, part, published), false);
      if (answer.sources.length > 0) return answer;
      await passPlaces(host, places, part, answer.reasons[0] ?? "it does not hold the file");
      for (const reason of answer.reasons) placed.push(reason);
    }
    // A game that is one file is served from the source plugin itself, so the job only waits until it can be.
    const answer = one ? await fromSourcePlugins(host, asked, skip, Date.now() + JOB_LOOK_MS, found) : null;
    if (answer?.pending !== undefined) throw new StillPreparing(part.rom, answer.unanswered !== true);
    if (answer !== null && answer.sources.length > 0) return answer;
    const got = one ? { reason: answer?.reasons[0] ?? "No source plugin has it" } : await fetchFromSourcePlugins(host, asked, skip, limit, found);
    if (!("reason" in got)) {
      if (proof !== "") await remember(proof, { ...got, at: new Date().toISOString() });
      return (await held()) ?? noCopy();
    }
    // Then this plugin's own search, as the full plugin's job makes when its index has nothing.
    const last = await own(placesIndex([], part), true);
    return last.sources.length > 0 ? last : { sources: [], reasons: [...placed, got.reason, ...last.reasons] };
  }
  try {
    const candidate = await provider.verified(request.title, expected, { wanted: part.rom });
    if (!candidate || !/^https:\/\/tic80\.com\/cart\//.test(candidate.url)) return noCopy();
    if (candidate.size === null || candidate.size > limit) {
      return { sources: [], reasons: ["The copy is above your download limit"] };
    }
    const verdict = await acquire(blobs, expected, candidate.url, { name: candidate.name, mime });
    if (!verdict.ok) return { sources: [], reasons: [verdict.reason] };
    if (proof !== "") {
      await remember(proof, { blob: verdict.digests.blob, size: verdict.digests.size, at: new Date().toISOString(), from: "TIC-80 website" });
    }
    return { sources: [verdict.source], reasons: [] };
  } catch (caught) {
    return { sources: [], reasons: [caught instanceof Error ? caught.message : String(caught)] };
  }
}

/** How long a job looks for one file before it says so. */
const JOB_LOOK_MS = 30_000;
/** How soon the job asks a source plugin again: a small file is there in a second or two, a large one is asked after less often. */
const WAIT_MS = 1_500;
const MAX_WAIT_MS = 5_000;
/** How long a source plugin that has not answered at all is asked again. */
const UNANSWERED_MS = 90_000;

/** Whether this job is waiting for a source plugin, having done the rest of its work in an earlier call. */
export function isWaiting(body: string): boolean {
  return (safeJson(body) as { continuation?: { waiting?: unknown } } | null)?.continuation?.waiting === true;
}

/** Have the files after the one a set's job waits for got at the same time. */
export async function askForNext(host: Host, body: string, platformSlug: string, title: string, next: readonly Part[], set: readonly string[]): Promise<void> {
  if (isWaiting(body)) await askAhead(host, { platformSlug, title, set }, next, (await indexerChoice(host)).skip);
}

/**
 * The job's answer while a source plugin is getting a file: the same call again soon. One that never answers is given up on,
 * which refuses the plays of a game of one file for a while: they would start the job afresh. Any other failure stays one.
 */
export async function waitForSource(host: Host, caught: unknown, body: string, hints: PlayHints | null): Promise<Response> {
  if (!(caught instanceof StillPreparing)) throw caught;
  // It may be waiting for this plugin, whose own job for it cannot start while others fill Ether's places.
  await serveMembers(host).catch(() => undefined);
  const { unanswered, asked = 0, ...continuation } = (safeJson(body) as { continuation?: { unanswered?: number; asked?: number } } | null)?.continuation ?? {};
  const since = caught.started ? undefined : (unanswered ?? Date.now());
  if (since !== undefined && Date.now() - since > UNANSWERED_MS) {
    const [part] = hints?.parts ?? [];
    const why = "The source plugin does not answer.";
    if (part !== undefined && hints?.zipName === undefined && hints?.parts.length === 1) await rememberNoSource(host, noSourceKey(hints.platformSlug, part), await currentSources(host), why, true);
    return json(200, { done: true, progress: `No copy found. ${why}` });
  }
  const progress = caught.started ? `Waiting for a source plugin to get ${caught.message}.` : `Asking a source plugin for ${caught.message}.`;
  return json(200, { continueInMs: Math.min(MAX_WAIT_MS, WAIT_MS + 100 * asked), continuation: { ...continuation, asked: asked + 1, waiting: true, ...(since === undefined ? {} : { unanswered: since }) }, progress });
}

/**
 * The answer for Ether's own play of a one-file game listed as a set's copy (`intake/listed-copy.ts`): the debrid's, one
 * held, or *pending* while the job fetches it. Null where a checked file is to be had instead, which source plugins offer.
 */
export async function listedAnswer(host: Host, game: { platformSlug: string; title: string; part: Part }, decided: ListedDecision): Promise<{ sources: PlayableSource[]; reasons: string[]; pending?: true; item?: string } | null> {
  type Answer = Awaited<ReturnType<typeof listedAnswer>>;
  const fromDebrid = (await debridAnswer(host, game, decided)) as Answer;
  if (fromDebrid !== null) return fromDebrid;
  const listed = await decided().catch(() => null);
  if (listed === null || listed === "out-of-time" || listed.kind !== "quicker") return null;
  if (listed.archive.proven !== null && (await heldQuicker(host, game.part.sha1, listed.archive)) === null) return null;
  return (await listedCopySource(host, game)) as Answer;
}

/** A game's files the debrid service holds, which stream from it (the full plugin's `debridFor` in `intake/play.ts`). */
export async function debridFor(host: Host, deadlineAt: number): Promise<(hints: { platformSlug: string; parts: Part[] }, title: string) => Promise<{ sources: PlayableSource[]; reasons: string[] } | null>> {
  const { skip } = await indexerChoice(host);
  return async ({ platformSlug, parts: [part] }, title) => {
    if (part === undefined || platformSlug === "") return null;
    const source = await debridCopy(host, { platformSlug, title: title || part.rom, part }, skip, deadlineAt).catch(() => null);
    return source === null ? null : { sources: [source], reasons: [] };
  };
}

/**
 * What the source plugins have of a game that is one file: torrents, then what `own` gets from the places they name, then
 * what they open themselves. A set's files are the job's, and TIC-80's carts are not asked for.
 */
export async function offeredCopies(host: Host, hints: PlayHints, title: string, skip: readonly string[], deadlineAt: number, own: (index: FileIndex) => Promise<ResolveResponse>): Promise<ResolveResponse | null> {
  const [part] = hints.parts;
  if (part === undefined || hints.parts.length > 1 || hints.platformSlug === "" || hints.platformSlug === "tic-80") return null;
  try {
    const wanted = await wantedNow(host, { platformSlug: hints.platformSlug, title: title || part.rom, part });
    if (foundNoneLately(wanted)) return null;
    // Too late to hear of a place, so not the time to have the source plugin get the file as well.
    if (deadlineAt - Date.now() < LEAST_SEARCH_MS) return yetToAnswer(wanted);
    const found = await searchCopies(host, wanted, skip, Math.min(JOB_SEARCH_MS, deadlineAt - Date.now() - PLACES_MS));
    const places = await livePlaces(host, found.places, part);
    if (places.length > 0) {
      const torrents = found.candidates.filter(({ infoHash }) => infoHash !== undefined);
      const streamed = torrents.length === 0 ? null : await fromSourcePlugins(host, wanted, skip, deadlineAt - PLACES_MS, { ...found, candidates: torrents });
      if ((streamed?.sources.length ?? 0) > 0) await noteOffer(host, wanted);
      const placed = await own(placesIndex(places, part));
      const sources = [...(streamed?.sources ?? []), ...placed.sources];
      if (sources.length > 0) return { sources, reasons: placed.reasons };
      // Refused once a job has found no copy, so that a play cannot wait for the same job for ever.
      if (placed.pending !== undefined) return placed;
      // A file the catalogue has no SHA-1 for is checked by downloading it, which is a job's.
      if ((placesIndex(places, part).unproven?.() ?? []).length > 0) return { ...placed, pending: { platformSlug: hints.platformSlug } };
    }
    const answer = await fromSourcePlugins(host, wanted, skip, deadlineAt, found);
    if (answer !== null && answer.sources.length > 0) await noteOffer(host, wanted);
    // What a job did not find earlier no longer stands once a source plugin is getting it.
    if (answer?.pending !== undefined && answer.unanswered !== true) await forgetNoSource(host, noSourceKey(hints.platformSlug, part));
    return answer;
  } catch (caught) {
    console.log(`[source-plugins] ${part.rom}: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)}`);
    return null;
  }
}

/** A play asks nobody with less time than this left. */
const LEAST_SEARCH_MS = 3_500;
/** What a play keeps of its time for a place it is told of: a few reads, the longest of which asks for 2 s. */
const PLACES_MS = 2_500;

/** Use the release's catalogue records and checksums without adopting its source attachments. */
export function catalogueIndex(index: PrebuiltIndex): PrebuiltIndex {
  const platforms = Object.fromEntries(Object.entries(index.platforms).map(([slug, entry]) => [
    slug, { sha256: entry.sha256, bytes: entry.bytes, games: entry.games, records: entry.records, metadata: entry.metadata },
  ]));
  return { version: index.version, ingestFormat: index.ingestFormat, builtAt: index.builtAt,
    platforms, former: index.former, cloneLists: index.cloneLists };
}

export function catalogueMetadata(meta: PlatformMeta): PlatformMeta {
  const { slug, label, games, records, shaShards, crcShards, gameShards, idBuckets, builtAt, rejected, format, layout, blob, metadata } = meta;
  return { slug, label, games, records, shaShards, crcShards, gameShards, idBuckets, builtAt, rejected, format, layout, blob, metadata,
    // Games only a signed-in account can download, which the library lists when a source plugin has one.
    ...(meta.accountOnly === undefined ? {} : { accountOnly: meta.accountOnly }),
    source: { url: "", authority: "catalogue", header: "", license: "", signature: meta.source?.signature } };
}
