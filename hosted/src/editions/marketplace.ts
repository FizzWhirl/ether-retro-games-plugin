// Runtime features provided by the Marketplace build.
import type { PrebuiltIndex } from "../sources/prebuilt.ts";
import type { PlatformMeta } from "../sources/store.ts";
import type { BlobStore } from "../sources/blob.ts";
import type { Part, ResolveOptions, ResolveRequest, ResolveResponse, VerifiedBlob } from "../intake/resolve.ts";
import type { PlaybackProvider } from "../providers/registry.ts";
import { acquire, type Expected, type PlayableSource } from "../sources/verify.ts";
import { safeJson } from "../intake/request.ts";
import type { Host } from "../host.ts";
import { json, type Response } from "../http.ts";
import { base64Decode, utf8Decode } from "../sources/bytes.ts";
import { forgetNoSource, noSourceKey } from "../intake/no-source.ts";
import { askAhead, debridCopy, fetchFromSourcePlugins, fromSourcePlugins, noteOffer, StillPreparing, wantedNow } from "../intake/source-plugins.ts";
import { debridAnswer, decideCopy, heldQuicker, listedCopySource, prepareListedCopy, type ListedDecision } from "../intake/listed-copy.ts";
import { indexerChoice, type PlayHints } from "../intake/play.ts";
import { Tic80Provider } from "../providers/tic80.ts";

export function loadProviders(host: Host, options: { enabled?: string[] | null } = {}): { providers: PlaybackProvider[]; errors: string[] } {
  return { providers: options.enabled?.includes("tic80") === false ? [] : [new Tic80Provider(host)], errors: [] };
}

export function orderProviders<T>(providers: T[]): T[] { return providers; }

export function catalogueBody(response: { status: number; body: string; bodyBase64?: string }, url: string): string {
  if (response.status >= 400) throw new Error(`${url} answered ${response.status}`);
  const body = response.bodyBase64 === undefined ? response.body : utf8Decode(base64Decode(response.bodyBase64));
  if (body.length > 32 * 1024 * 1024) throw new Error("The catalogue list is too large");
  return body;
}

export { signedIn } from "./stock-record.ts";
export { firmware, firmwareIdentifiers, firmwareByPlatform, firmwareContent } from "./marketplace-firmware.ts";

export function empty() { return []; }
export async function noItems(): Promise<ReadonlySet<string>> { return new Set(); }
export function emptyObject() { return {}; }
export function missing() { return null; }
export function disabled() { return false; }

export function noCopy() { return { sources: [], reasons: ["No copy is available for this download"] }; }
export function noPreparation() { return { note: "No copy is available for this download", ready: false, passed: false }; }

export const emptyPlatforms: ReadonlySet<string> = new Set();

export function isZip(name: string): boolean { return /\.zip$/i.test(name); }

export class NoSetIndex {
  readiness() { return "complete"; }
  builtAt() { return null; }
  agedFrom() { return null; }
  lookupDigest() { return null; }
  lookupPackedAll() { return []; }
  allDiscImages() { return []; }
}

export async function plainFetch<T>(_host: Host, url: string, attempt: (headers: Record<string, string>) => Promise<T>): Promise<T> {
  const host = /^https:\/\/([^/:?#]+)\//.exec(url)?.[1];
  if (host === undefined || !["github.com", "release-assets.githubusercontent.com", "raw.githubusercontent.com", "hasheous.org", "tic80.com"].includes(host)) {
    throw new Error("This URL is outside the catalogue and cart sources");
  }
  return await attempt({});
}

export async function unsigned<T>(_host: Host, sources: T[]): Promise<T[]> { return sources; }

/** The status of a refused download, read from its error as the full edition's account module reads it. */
export function refusalInError(caught: unknown): number | null {
  const found = /HTTP (401|403)\b/.exec(caught instanceof Error ? caught.message : String(caught));
  return found === null ? null : Number(found[1]);
}

export function digestMatches(expected: { sha1: string; crc32: string; size: number | null; alt?: readonly string[] },
  candidate: { sha1?: string; crc32?: string; size: number | null }): boolean {
  if (expected.size !== null && candidate.size !== expected.size) return false;
  return expected.sha1 !== "" && candidate.sha1?.toLowerCase() === expected.sha1.toLowerCase()
    || expected.alt?.includes(candidate.sha1 ?? "") === true
    || expected.crc32 !== "" && candidate.crc32?.toLowerCase() === expected.crc32.toLowerCase();
}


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
    // A game that is one file is served from the source plugin itself, so the job only waits until it can be.
    if (options.streams === true) {
      const answer = await fromSourcePlugins(host, await wantedNow(host, wanted), skip, Date.now() + JOB_LOOK_MS);
      if (answer?.pending !== undefined) throw new StillPreparing(part.rom, answer.unanswered !== true);
      return answer ?? { sources: [], reasons: ["No source plugin has it"] };
    }
    const got = await fetchFromSourcePlugins(host, { ...wanted, set: request.siblings ?? [part.rom] }, skip, limit);
    if ("reason" in got) return { sources: [], reasons: [got.reason] };
    if (proof !== "") await remember(proof, { ...got, at: new Date().toISOString() });
    return (await held()) ?? noCopy();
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

/** The job's answer while a source plugin is getting a file: the same call again soon. Any other failure stays one. */
export function waitForSource(caught: unknown, body: string): Response {
  if (!(caught instanceof StillPreparing)) throw caught;
  const { unanswered, asked = 0, ...continuation } = (safeJson(body) as { continuation?: { unanswered?: number; asked?: number } } | null)?.continuation ?? {};
  const since = caught.started ? undefined : (unanswered ?? Date.now());
  if (since !== undefined && Date.now() - since > UNANSWERED_MS) return json(200, { done: true, progress: "No copy found. The source plugin does not answer." });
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

/** The source plugins' copies of a game that is one file. A set's files are the job's, and TIC-80's carts are not asked for. */
export async function offeredCopies(host: Host, hints: PlayHints, title: string, skip: readonly string[], deadlineAt: number): Promise<ResolveResponse | null> {
  const [part] = hints.parts;
  if (part === undefined || hints.parts.length > 1 || hints.platformSlug === "" || hints.platformSlug === "tic-80") return null;
  try {
    const wanted = await wantedNow(host, { platformSlug: hints.platformSlug, title: title || part.rom, part });
    const answer = await fromSourcePlugins(host, wanted, skip, deadlineAt);
    if (answer !== null && answer.sources.length > 0) await noteOffer(host, wanted);
    // What a job did not find earlier no longer stands once a source plugin is getting it.
    if (answer?.pending !== undefined && answer.unanswered !== true) await forgetNoSource(host, noSourceKey(hints.platformSlug, part));
    return answer;
  } catch (caught) {
    console.log(`[source-plugins] ${part.rom}: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)}`);
    return null;
  }
}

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
