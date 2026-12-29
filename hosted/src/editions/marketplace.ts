// Runtime features provided by the Marketplace build.
import type { PrebuiltIndex } from "../sources/prebuilt.ts";
import type { PlatformMeta } from "../sources/store.ts";
import type { BlobStore } from "../sources/blob.ts";
import type { Part, ResolveOptions, ResolveRequest, ResolveResponse, VerifiedBlob } from "../intake/resolve.ts";
import type { PlaybackProvider } from "../providers/registry.ts";
import { acquire, type Expected } from "../sources/verify.ts";
import type { Host } from "../host.ts";
import { error, json } from "../http.ts";
import { base64Decode, utf8Decode } from "../sources/bytes.ts";
import { fromSourcePlugins } from "../intake/source-plugins.ts";
import type { PlayHints } from "../intake/play.ts";
import { Tic80Provider } from "../providers/tic80.ts";

export function loadProviders(host: Host, options: { enabled?: string[] | null } = {}) {
  return { providers: options.enabled?.includes("tic80") === false ? [] : [new Tic80Provider(host)], errors: [] };
}

export function orderProviders<T>(providers: T[]): T[] { return providers; }

export function catalogueBody(response: { status: number; body: string; bodyBase64?: string }, url: string): string {
  if (response.status >= 400) throw new Error(`${url} answered ${response.status}`);
  const body = response.bodyBase64 === undefined ? response.body : utf8Decode(base64Decode(response.bodyBase64));
  if (body.length > 32 * 1024 * 1024) throw new Error("The catalogue list is too large");
  return body;
}

export function firmware() { return json(200, []); }
export function firmwareIdentifiers() { return json(200, []); }
export function firmwareByPlatform() { return new Map(); }
export function firmwareContent() { return error(404, "No firmware is available"); }

export function empty() { return []; }
export function emptyMap() { return new Map(); }
export function emptyObject() { return {}; }
export function missing() { return null; }
export function omitted() { return undefined; }
export function disabled() { return false; }
export function untouched<T>(value: T): T { return value; }

export function listedDecision() { return async () => ({ kind: "unproven" }); }
export function noCopy() { return { sources: [], reasons: ["No copy is available for this download"] }; }
export function noPreparation() { return { note: "No copy is available for this download", ready: false, passed: false }; }

export const emptyPlatforms: ReadonlySet<string> = new Set();
export const supportedCensus = ["TIC-80"] as const;

export function isZip(name: string): boolean { return /\.zip$/i.test(name); }

export class NoSetIndex {
  readiness() { return "complete"; }
  builtAt() { return null; }
}

export async function accessOf(host: Host) {
  const policy = (await host.sources?.resolve({ kind: "debrid" })) as { enabled?: unknown } | null | undefined;
  return { signedIn: false, debrid: policy?.enabled === true, enabled: ["tic80"] };
}

export async function plainFetch<T>(_host: Host, url: string, attempt: (headers: Record<string, string>) => Promise<T>): Promise<T> {
  const host = /^https:\/\/([^/:?#]+)\//.exec(url)?.[1];
  if (host === undefined || !["github.com", "release-assets.githubusercontent.com", "raw.githubusercontent.com", "hasheous.org", "tic80.com"].includes(host)) {
    throw new Error("This URL is outside the catalogue and cart sources");
  }
  return await attempt({});
}

export async function unsigned<T>(_host: Host, sources: T[]): Promise<T[]> { return sources; }

export function digestMatches(expected: { sha1: string; crc32: string; size: number | null; alt?: readonly string[] },
  candidate: { sha1?: string; crc32?: string; size: number | null }): boolean {
  if (expected.size !== null && candidate.size !== expected.size) return false;
  return expected.sha1 !== "" && candidate.sha1?.toLowerCase() === expected.sha1.toLowerCase()
    || expected.alt?.includes(candidate.sha1 ?? "") === true
    || expected.crc32 !== "" && candidate.crc32?.toLowerCase() === expected.crc32.toLowerCase();
}

export async function noExtras() { return []; }

export async function resolveMarketplace(
  _host: Host,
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
  if (/\.rap$/i.test(part.rom)) return noCopy();
  const ready = await held();
  if (ready !== null) return ready;
  const provider = providers.find((entry) => entry.key === "tic80" && entry.covers?.(request.platformSlug ?? ""));
  const limit = options.downloadLimit ?? Number.POSITIVE_INFINITY;
  if (provider?.verified === undefined) return noCopy();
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

/** The source plugins' copies of a game that is one file. A set's files, and TIC-80's carts, are not asked for. */
export async function offeredCopies(host: Host, hints: PlayHints, title: string, skip: readonly string[], deadlineAt: number): Promise<ResolveResponse | null> {
  const [part] = hints.parts;
  if (part === undefined || hints.parts.length > 1 || hints.platformSlug === "" || hints.platformSlug === "tic-80") return null;
  try {
    return await fromSourcePlugins(host, { platformSlug: hints.platformSlug, title: title || part.rom, part }, skip, deadlineAt);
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
    source: { url: "", authority: "catalogue", header: "", license: "", signature: meta.source?.signature } };
}
