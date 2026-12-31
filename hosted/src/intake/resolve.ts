// Resolving one item to a playable source.
//
// Two callers, and the clock is what separates them:
//
//   * **Playback** (`answerFromLocal`, `answerFromVerified`) has the few seconds Ether gives a resolve
//     (`intake/budget.ts`). It answers from what the plugin already holds, a verified blob, a proved
//     stream or the set index, and otherwise says a job is needed. It takes no provider, so it
//     cannot start a search.
//   * **A job** (`prepare`, from `/ether/job/prepare-item`) has no clock. It walks every tier, cheapest
//     first, downloads up to the owner's limit, and remembers what it verified, so the play that
//     asks again answers at once.
//
// The record's own digests are the authority throughout. Search quality only decides how often a
// candidate is found; it never decides whether one is called verified.

import type { Host } from "../host.ts";
// @marketplace import { resolveMarketplace } from "../editions/marketplace.ts";
// @marketplace import { told } from "../editions/stock-record.ts";
// @marketplace import { sourcePluginIds } from "./source-plugins.ts";
// @marketplace import { indexerChoice } from "./play.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore, noteEvicted } from "../sources/blob.ts";
import { noteKept } from "../sources/discard.ts";
import { toBytes } from "../sources/bytes.ts";
import { acceptedSha1s, matchedDigests, declaredFor, streamedRange } from "../sources/declared.ts";
import { RANGED_ARCHIVE_MIN_BYTES, rangedMemberArchive, rangedZipMember } from "../sources/ranged-zip.ts";
import {
  acquire,
  hashRemote,
  remoteArchiveSource,
  verifyInArchive,
  verifyZipMember,
  type Expected,
  type MemberVerdict,
  type PlayableSource,
} from "../sources/verify.ts";
import { digestMatches, downloadUrl, type ArchiveOrgProvider, type Candidate } from "../providers/archiveorg.ts";
import { containerFormat } from "../sources/containers.ts";
import type { PlaybackProvider } from "../providers/registry.ts";
import { CollectionIndexer, indexedArchive, isZip, itemFileUrl, type PackedEntry } from "../providers/collections.ts";
import { packZipMember } from "../providers/packs.ts";
import type { ReleaseKind } from "../sources/release-kinds.ts";
import { archiveOrigin, checkTrusted, rememberTrusted, trustedArchive, trustedMatch, trustedSets } from "../sources/trusted.ts";
import { appendAll } from "../guest-limits.ts";
import { jobFetches, overOwnerLimits, ownerLimits } from "../limits.ts";
import { sizeWords } from "../numbers.ts";
import { viewerDownloadBytes } from "./budget.ts";
import { archiveMime, decisionFor, provenWords, servesCopy, servesWhole, type ListedDecision } from "./listed-copy.ts";
import { badPackMembers, choosePackMember, earlyPackSource, packOrigin, rememberBadPackMember } from "./early-pack.ts";
import { accountConfigured, accountNote, sessionForSources, signSources, signWithHeldSession, withArchiveAccount } from "../sources/archive-account.ts";
import { needsAccountReason, restrictedItems } from "../sources/restricted.ts";
import { failedStreamUrl, forgetUnfetched, noteAbsent, noteOffered, noteUnread, passedBy, rememberRemote, streamGate, type RemoteRecord } from "../sources/remote-streams.ts";
import { baseOf, extensionOf } from "../sources/names.ts";
import { placeOf } from "../sources/source-label.ts";

/**
 * Held back from a playback call's budget for what follows the index's answer: the member's digest
 * and the KV write.
 */
export const INDEX_RESERVE_MS = 250;

/**
 * What one read of the collection index is assumed to cost on a playback call: a bucket blob read
 * out of the cache and parsed. Measured at about 1.6 s on `arcade` under load, so 2 s.
 *
 * **Ether checks the deadline after a call, not between its steps.** On v0.3.16 a call that runs
 * past it counts as a crash, and five in ten minutes disable the plugin. The `deadlineAt` checks in
 * this file run between host calls, so a single slow one started with 100 ms left still overruns:
 * a step starts on a playback call only when this much is left, and otherwise the call defers.
 */
export const VIEWER_INDEX_READ_MS = 2000;

/**
 * What one archive host call — reopening a cached copy, extracting a member — is assumed to cost
 * on a playback call. Bounded by the size cap the index tier applies first
 * (`viewerDownloadBytes`), so a member is at most a few MiB, which the host hashes natively.
 */
export const VIEWER_ARCHIVE_STEP_MS = 1000;

/**
 * What one network round trip — a provider listing, a debrid availability check — is assumed to
 * cost on a playback call: a provider search was measured at 1–3 s.
 */
export const VIEWER_FETCH_MS = 2500;

/**
 * How many candidates one resolve will consider.
 *
 * Each costs a download to check. With one
 * provider this was the provider's own row limit; across several it has to be bounded here
 * or the first provider's answers could consume the entire budget.
 */
export const CANDIDATE_LIMIT = 12;

/**
 * The KV key holding a verified blob for one digest.
 *
 * **`v2`, because `v1` records named the wrong blob.** When a member of an archive verified, the
 * record carried the *archive's* blob ref beside the *member's* size, and the replay built a
 * `download` source from that pair: Ether opened the ZIP and refused it
 * (`kindstream: blobRef size 11422 != declared 34128`), so every archive-verified item was
 * unplayable. The shape of a record did not change — its meaning did, which is exactly when a new
 * key is right: `v1` entries are now unreachable rather than read as if they were `v2`, so an
 * install that verifies between the two versions cannot serve the ZIP as a game whose length
 * happens to match.
 */
export function verifiedKey(sha1: string): string {
  return `verified:v2:${sha1.toLowerCase()}`;
}

/**
 * What a part's proved copy is remembered by: its SHA-1, or, for a file the catalogue lists with no
 * SHA-1 of its own (an En-ROMs CHD inside a ZIP, pinned by range, ADR-0091), the CRC-32 and size a
 * member of an archive is checked by. "" when it has neither, and nothing is remembered.
 */
export function proofKey(part: { sha1: string; crc32: string; size: number | null }): string {
  if (part.sha1) return part.sha1;
  return part.crc32 && part.size !== null && part.size > 0 ? `crc32:${part.crc32.toLowerCase()}:${part.size}` : "";
}

/** The `from` of a kept copy downloaded from `url`. */
export function fromUrl(url: string): Pick<VerifiedBlob, "from"> {
  const from = placeOf(url);
  return from === undefined ? {} : { from };
}

/** A blob we downloaded and proved, remembered by the digest that proved it. */
export interface VerifiedBlob {
  blob: string;
  size: number;
  at: string;
  /** Where it was downloaded from (`placeOf`), for its name in History; absent before 1.0.3. */
  from?: string;
}

export async function rememberVerified(
  kv: { put(key: string, value: string): void | Promise<void> },
  sha1: string,
  blob: VerifiedBlob,
): Promise<void> {
  await kv.put(verifiedKey(sha1), JSON.stringify(blob));
  // Kept from now on, before this instance's view of the kept records next refreshes.
  noteKept(blob.blob);
}

export async function recallVerified(
  kv: { get(key: string): string | null | Promise<string | null> },
  sha1: string,
): Promise<VerifiedBlob | null> {
  const raw = await kv.get(verifiedKey(sha1));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<VerifiedBlob>;
    if (typeof parsed.blob !== "string" || typeof parsed.size !== "number") return null;
    return {
      blob: parsed.blob,
      size: parsed.size,
      at: typeof parsed.at === "string" ? parsed.at : "",
      ...(typeof parsed.from === "string" ? { from: parsed.from } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * A remembered verification, checked against the cache it points into.
 *
 * **A verified record outlives its blob.** Ether's library cache has a quota and evicts, and the
 * record lives in KV, which does not. Trusted blindly, an evicted blob was handed to Ether as a
 * source with nothing behind it: measured live, 39 of 41 verified records pointed at evicted blobs,
 * and a prepared 13-file set streamed its first 39 bytes and stopped. So the blob is read one byte
 * before it is believed, and a record whose blob is gone is deleted and reported `evicted`, so the
 * file is found and verified again.
 *
 */
export async function checkVerified(
  host: Host,
  sha1: string,
): Promise<{ blob: VerifiedBlob | null; evicted: boolean }> {
  const blob = await recallVerified(host.kv, sha1);
  if (blob === null) return { blob: null, evicted: false };
  if (blob.size <= 0) return { blob, evicted: false };
  try {
    const first = toBytes(await host.cache.read(blob.blob, { offset: 0, length: 1 }));
    if (first.length > 0) return { blob, evicted: false };
  } catch {
    // Missing or unreadable: the same answer.
  }
  await host.kv.delete(verifiedKey(sha1));
  await noteEvicted(host, blob.at);
  return { blob: null, evicted: true };
}

/** One part of a multi-file item, as the catalogue holds it. */
export interface Part {
  rom: string;
  sha1: string;
  crc32: string;
  size: number | null;
  /** Other trusted sources' SHA-1s for the same file: a copy matching one verifies (`Expected.alt`). */
  alt?: string[];
  /** The game's kind of release (`SetFile.kind`), absent for a plain game: a copy found by name is of this kind. */
  kind?: ReleaseKind;
  /** The game's MAME short names (`SetFile.sets`), which find its software list's per-game ZIP (ADR-0108). */
  sets?: string[];
}

/** Whether `sha1` is one of another trusted source's checksums for this part, not the catalogue's. */
function altMatch(part: Part, sha1: string | undefined): sha1 is string {
  const got = (sha1 ?? "").trim().toLowerCase();
  return got !== "" && got !== part.sha1.trim().toLowerCase() && (part.alt ?? []).includes(got);
}

/** What the resolver needs to know about an item. */
export interface ResolveRequest {
  title: string;
  parts: Part[];
  /** True for a disc platform, which searches the optical formats first. */
  optical?: boolean;
  /** The platform, so an index built for it can be consulted before any search. */
  platformSlug?: string;
  /**
   * The catalogue's names for every part of the item, when the request is one part of several: a
   * track sheet whose track names a collection changed is repaired to these (`verifyInArchive`).
   */
  siblings?: readonly string[];
  /**
   * The listed copy's decision for this game (ADR-0070, `intake/listed-copy.ts`), when the caller made
   * it: Ether's play route, so the debrid answer and every tier share one, bounded by the play's
   * deadline. Absent, each entry point here makes its own, once ({@link withListed}).
   */
  listed?: ListedDecision;
  /** What looks this file's copies up, when it is not the platform's own index ({@link ownIndex}). */
  index?: FileIndex;
}

/** Where one file's copies are looked up: loose files by SHA-1, packs' members by CRC-32 and size, archives by name. */
export interface FileIndex extends Pick<CollectionIndexer, "readiness" | "lookupDigest" | "lookupPackedAll"> {
  archive: typeof indexedArchive;
  /** The sets whose copy may be served by a confident match of its name. */
  trusted(host: Host, platformSlug: string): Promise<ReadonlySet<string>>;
  /**
   * For an index of what somebody else says is there: whether archive.org publishes this SHA-1 for the file. Asked by a
   * job of a file that is streamed, as nothing else checks it before it plays.
   */
  published?(identifier: string, name: string, sha1: string): Promise<boolean>;
  /** For such an index: the files said to be this one, where the catalogue has no SHA-1 to look one up by. */
  unproven?(): Candidate[];
}

/** The platform's own index. */
function ownIndex(host: Host): FileIndex {
  const indexer = new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) });
  return {
    readiness: async (platformSlug) => await indexer.readiness(platformSlug),
    lookupDigest: async (platformSlug, sha1, blobs) => await indexer.lookupDigest(platformSlug, sha1, blobs),
    lookupPackedAll: async (platformSlug, crc32, size, blobs, stillHeld) => await indexer.lookupPackedAll(platformSlug, crc32, size, blobs, stillHeld),
    archive: indexedArchive,
    trusted: trustedSets,
  };
}

/**
 * The request with its listed copy's decision, made once for every tier of this call to share: the
 * caller's, or a new one bounded by `mayRead` (a play's deadline) or by nothing (a job's).
 */
function withListed<T extends ResolveRequest>(host: Host, request: T, part: Part, mayRead?: () => boolean): T & { listed: ListedDecision } {
  if (request.listed !== undefined) return request as T & { listed: ListedDecision };
  return { ...request, listed: decisionFor(host, { platformSlug: request.platformSlug ?? "", title: request.title, part }, mayRead) };
}

/** The answer Ether's resolve route expects. */
export interface ResolveResponse {
  sources: PlayableSource[];
  /** Why nothing was served, when nothing was. */
  reasons: string[];
  /**
   * Set when the answer is "not yet" rather than "no": there is work to do and a job can do it.
   *
   * Ether's pending reply (v0.3.13, ether#533) turns this into a retry instead of a failure, so a
   * resolver no longer has to pretend a buildable answer is a missing one.
   */
  pending?: { platformSlug: string };
  /**
   * The archive the file was verified inside, when it was. A set's other files are usually in the
   * same one, so preparing a set tries it first instead of searching again for every file.
   */
  archive?: ArchiveOrigin;
}

/** An archive a member was verified in: enough to open it again with `verifyInArchive`. */
export interface ArchiveOrigin {
  url: string;
  name: string;
  label: string;
}

/**
 * The checks every path makes before any tier: one part with a digest, or a refusal that says why.
 *
 * Since Ether v0.3.15 a multi-part item arrives here one part at a time: the route narrows the
 * parts to the `partIndex` Ether asked for (ether#576). More than one part therefore means a
 * request for a set as a whole, from a host that does not ask per part. It is refused rather than
 * answered with the first part, which would silently hand over disc 1 as though it were the set.
 */
function preflight(request: ResolveRequest): { part: Part; expected: Expected } | { refused: ResolveResponse } {
  if (request.parts.length === 0) return { refused: { sources: [], reasons: ["the catalogue lists no files for this item"] } };
  if (request.parts.length > 1) {
    return {
      refused: {
        sources: [],
        reasons: [
          `a ${request.parts.length}-part set was asked for as a whole: each part is resolved on its own ` +
            `(Ether v0.3.15 asks by partIndex), and serving one part alone would hand over an incomplete game`,
        ],
      },
    };
  }
  const part = request.parts[0]!;
  if (!part.sha1 && !part.crc32) {
    return { refused: { sources: [], reasons: ["the catalogue record has no digest, so nothing could verify a download"] } };
  }
  return { part, expected: { sha1: part.sha1, crc32: part.crc32, size: part.size, ...(part.alt === undefined ? {} : { alt: part.alt }) } };
}

/**
 * Tier 1: a blob this plugin already downloaded and proved, remembered by its SHA-1; else a copy a job
 * chose from a trusted set (ADR-0049), remembered the same way.
 */
async function fromVerified(host: Host, request: ResolveRequest & { listed: ListedDecision }, part: Part): Promise<ResolveResponse | null> {
  const cached = proofKey(part) ? (await checkVerified(host, proofKey(part))).blob : null;
  if (!cached) {
    const trusted = await checkTrusted(host, part.sha1);
    if (trusted === null) return null;
    // A one-file game's copy is served only where the one decision serves it, so a game listed as its
    // proven file is not answered by a copy of another name and size (ADR-0070). One part of several
    // is listed in the set's shape, which this decision is not for.
    const onePart = (request.siblings?.length ?? 0) <= 1;
    if (onePart) {
      const listed = await request.listed();
      if (listed === "out-of-time") {
        return request.platformSlug
          ? { sources: [], reasons: [`${part.rom}: no time was left to decide which copy is listed, so the item is being prepared`], pending: { platformSlug: request.platformSlug } }
          : null;
      }
      if (!servesCopy(listed, trusted, part.rom)) return null;
    }
    return {
      sources: [
        {
          id: `trusted:${part.sha1}`,
          origin: "trusted",
          pattern: "download",
          mime: trusted.mime,
          size: trusted.size,
          blobRef: trusted.blob,
          // @full-only
          label: `from a trusted r-Roms set, ${trusted.origin}; matched by name, not by the catalogue's checksum`,
          // @end-full
          // @marketplace label: `from a trusted set, ${trusted.origin}; matched by name, not by the catalogue's checksum`,
        },
      ],
      // @full-only
      reasons: [`${trusted.origin} is served on a confident name match: r-Roms names its set (ADR-0049)`],
      // @end-full
      // @marketplace reasons: [`${trusted.origin} is served on a confident name match (ADR-0049)`],
    };
  }
  return {
    sources: [
      {
        id: `verified:${proofKey(part)}`,
        origin: "verified",
        pattern: "download",
        mime: romMime(part.rom),
        size: cached.size,
        blobRef: cached.blob,
        ...(cached.from === undefined ? {} : { from: cached.from }),
        label: part.sha1 ? `verified by sha1 ${part.sha1.slice(0, 12)}` : `verified by CRC-32 ${part.crc32} and size`,
      },
    ],
    reasons: [],
  };
}

/**
 * **A verified blob only**, for a resolve with no searching provider switched on. Bytes this plugin
 * already proved against the catalogue's digest are served whichever sources are enabled: they were
 * verified, not trusted to a source. Measured live with archive.org off and r-Roms and Minerva on:
 * `prepare-item` verified the file from an r-Roms set, the retried resolve skipped every local tier
 * because nothing "searchable" was on, asked Minerva, which answered pending again, and every Play
 * looped job → pending → job until it gave up.
 */
export async function answerFromVerified(host: Host, request: ResolveRequest): Promise<ResolveResponse | null> {
  const checked = preflight(request);
  if ("refused" in checked) return null;
  return await fromVerified(host, withListed(host, request, checked.part), checked.part);
}

/**
 * **Playback**: answer from what this plugin already holds, or say a job is needed.
 *
 * Tier 1 (a remembered verified blob), a remembered stream a published digest proved (ADR-0032), and
 * tier 2 (the collection index: a loose file by digest, an archive small enough for `budgetMs` that a
 * job already fetched, or on a host that checks members a `container` stream) and nothing else. It
 * never downloads, and starts
 * a host call only when what is left of `budgetMs` covers it (`VIEWER_INDEX_READ_MS`,
 * `VIEWER_ARCHIVE_STEP_MS`): on v0.3.16 an overrun counts as a crash. It takes **no provider**, so a playback
 * request cannot start a live search by construction: a search is 1–3 s and wants a download behind
 * it, which a viewer budget of five seconds does not reliably hold.
 * Anything that needs more time comes back `pending`, which the route turns into Ether's pending
 * reply naming `/ether/job/prepare-item`.
 */
export async function answerFromLocal(
  host: Host,
  blobs: BlobStore,
  asked: ResolveRequest,
  options: { budgetMs: number; now?: () => Date },
): Promise<ResolveResponse> {
  const checked = preflight(asked);
  if ("refused" in checked) return checked.refused;
  const { part, expected } = checked;

  // The budget runs from here, so the verified-blob read below is counted against it.
  const startedAt = Date.now();
  // **The listed copy's decision is bounded by this play's deadline** (ADR-0070): out of time, the
  // play answers pending and the job decides.
  const decideBy = startedAt + Math.max(0, options.budgetMs - INDEX_RESERVE_MS);
  const request = withListed(host, asked, part, () => Date.now() + VIEWER_INDEX_READ_MS < decideBy);
  const cached = await fromVerified(host, request, part);
  if (cached) return cached;
  const nowMs = (): number => (options.now?.() ?? new Date()).getTime();

  // **Then a stream proved by a published digest** (ADR-0032, realising ADR-0006): a file a job
  // matched by archive.org's SHA-1 and remembered, answered as a `range` source with nothing
  // downloaded. One KV read. Held back when the last stream offered for this file failed to open.
  const gate = part.sha1 ? await streamGate(host.kv, part.sha1, nowMs(), { platform: request.platformSlug ?? "", sample: request.title || part.rom }) : null;
  const streamNotes: string[] = gate?.kind === "held" ? [gate.reason] : [];
  if (gate?.kind === "open" && gate.record !== null && gate.record.streamOnly !== true && (await jobFetches(host, gate.record.size)) && request.platformSlug) {
    return {
      sources: [],
      reasons: [
        `${gate.record.identifier}/${gate.record.name} is downloaded and verified by a job: Ether reads a range ` +
          "source in 4 MiB windows, far slower than one download",
      ],
      pending: { platformSlug: request.platformSlug },
    };
  }
  if (gate?.kind === "open" && gate.record !== null) {
    const offered = await offerStream(host, part.sha1, [remoteRangeSource(part, gate.record)], {
      identifier: gate.record.identifier,
      url: gate.record.url,
      now: nowMs(),
      record: gate.record,
    });
    if ("sources" in offered) return { sources: offered.sources, reasons: [streamReason(gate.record)] };
    if (offered.job && request.platformSlug) {
      return { sources: [], reasons: [offered.reason], pending: { platformSlug: request.platformSlug } };
    }
    streamNotes.push(offered.reason);
  }
  const budgetMs = Math.max(0, options.budgetMs - (Date.now() - startedAt));

  const indexed = await lookupIndex(host, blobs, request, part, expected, {
    limit: viewerDownloadBytes(budgetMs),
    now: () => (options.now?.() ?? new Date()).toISOString(),
    mayDefer: true,
    deadlineAt: Date.now() + Math.max(0, budgetMs - INDEX_RESERVE_MS),
    // Streams only when the gate allows one, and members only on a host that checks them.
    ...(gate?.kind === "open" ? { stream: { now: nowMs, members: true } } : {}),
  });
  if (indexed.kind === "verified") return { sources: [indexed.source], reasons: [] };
  if (indexed.kind === "stream") return { sources: indexed.sources, reasons: [indexed.reason] };
  if (indexed.kind === "pending") {
    return { sources: [], reasons: [...streamNotes, indexed.reason], pending: { platformSlug: indexed.platformSlug } };
  }
  // Two different statements, and the reason must make the right one. With an entry that could not
  // be used, `lookupIndex` says why (a 404, a digest that did not match); with no entry at all, the
  // platform has an index (`lookupIndex` defers when it does not) and nothing in it under any
  // spelling of the title. Saying "not in the sets" after a failed download sent an operator
  // looking for a missing game that was there.
  return {
    sources: [],
    reasons: [
      ...streamNotes,
      indexed.reason ??
        `${part.rom} is not in ${request.platformSlug ?? "this platform"}'s indexed sets under any spelling of the title`,
      "a playback request cannot fall back to a live search",
    ],
  };
}

/**
 * Connections Ether reads a `range` source over: the most it takes (`kindstream.go`, 1 to 6; ether#896).
 *
 * Ether splits each read-ahead window of 256 KiB or more across them, and only for a plain byte-range
 * URL whose first answer carries a strong ETag, or a Last-Modified date well before its `Date`
 * (`httpreader.go`); otherwise it reads over one. They share the six-per-origin limit with a job's
 * download. A range archive.org answers from another of its servers is accepted on the same strong
 * ETag since v0.3.28 (ether#946); before that it ended the stream (ADR-0063, ADR-0064).
 */
export const RANGE_CONNECTIONS = 6;

/**
 * A remembered remote file as a `range` source (ADR-0032).
 *
 * Its own `size` (the remote length, which equals the catalogue's when the SHA-1 does) and the
 * catalogue's digests, which Ether checks as the bytes are read (`streamedRange`).
 */
function remoteRangeSource(part: Part, record: RemoteRecord): PlayableSource {
  return {
    id: `stream:${part.sha1.toLowerCase()}`,
    origin: "stream",
    pattern: "range",
    connections: RANGE_CONNECTIONS,
    mime: romMime(part.rom),
    size: record.size,
    url: record.url,
    ...matchedDigests(part, record.sha1),
    ...streamedRange(),
    label: `${record.identifier}/${record.name} (${proofWords(record.how)}; streamed from archive.org, not downloaded)`,
  };
}

function proofWords(how: RemoteRecord["how"]): string {
  return how === "hashed" ? "verified by Ether hashing the remote file" : `verified by archive.org's published ${how}`;
}

function streamReason(record: RemoteRecord): string {
  return (
    `streamed from archive.org: ${record.identifier}/${record.name} was proved the catalogued file ` +
    `(${proofWords(record.how)}) on ${new Date(record.at).toISOString().slice(0, 10)}; Ether reads it by range ` +
    "and does not hash it"
  );
}

/**
 * Hand Ether sources it fetches from archive.org itself, from a playback call (ADR-0032).
 *
 * Signed with the account only from a session this instance already holds: a playback call never
 * signs in (`signWithHeldSession`). An item only signed-in users may download is not offered without
 * one — the caller falls back to the job, which signs in and downloads. The offer is noted
 * (`noteOffered`), so being asked again moments later is read as the stream having failed.
 */
async function offerStream(
  host: Host,
  sha1: string,
  sources: PlayableSource[],
  options: { identifier: string; url: string; now: number; record?: RemoteRecord },
): Promise<{ sources: PlayableSource[] } | { reason: string; job: boolean }> {
  const restricted = (await restrictedItems(host.kv)).has(options.identifier);
  const signed = await signWithHeldSession(host, sources, () => options.now);
  if (restricted && signed === null) {
    // **Handed to the job when an account is saved**, which signs in and leaves the session held for
    // the next play. Measured: after Ether restarted, a restricted file the job had matched by digest
    // answered 409 on every play, because this said "prepared instead" and nothing was.
    const job = await accountConfigured(host);
    return {
      job,
      reason: job
        ? `${options.identifier} is limited to signed-in users and this instance holds no archive.org session, ` +
          "which a playback request does not have the time to start, so the job signs in first"
        : `${options.identifier} is limited to signed-in users and no archive.org account is saved`,
    };
  }
  await noteOffered(host.kv, sha1, options.now, options.url, options.record);
  return { sources: signed ?? sources };
}

/**
 * **A job**: every tier, with no clock, downloading up to the owner's limit ({@link ownerLimits}).
 *
 * The work a pending playback request hands over: the index tier downloads and verifies an archive
 * up to what one host download finishes (Ether v0.3.17 bounds it at ten minutes, ADR-0033; there
 * was no limit before), and the search tiers run when the index has nothing. The answer matters less than
 * what it leaves behind — a verified blob remembered by digest, so the retried playback request
 * answers from tier 1.
 */
export async function prepare(
  host: Host,
  blobs: BlobStore,
  providers: readonly PlaybackProvider[],
  request: ResolveRequest,
  options: Omit<ResolveOptions, "downloadLimit"> = {},
): Promise<ResolveResponse> {
  return resolveItem(host, blobs, providers, request, { ...options, downloadLimit: (await ownerLimits(host)).download });
}

/**
 * Resolve an item through every tier, cheapest first, with the download limit the caller gives.
 *
 * The engine under {@link prepare}, and what tests and probe scripts drive to exercise one tier at a
 * time. Playback does not call it: it calls {@link answerFromLocal}, which cannot search.
 */
export async function resolveItem(
  host: Host,
  blobs: BlobStore,
  provider: ArchiveOrgProvider | readonly PlaybackProvider[],
  request: ResolveRequest,
  options: ResolveOptions = {},
): Promise<ResolveResponse> {
  // @marketplace if (request.platformSlug && (await told(host, request.platformSlug))) return await fromSources(host, blobs, provider, request, options);
  const answer = await resolveTiers(host, blobs, provider, request, options);
  // @marketplace if (answer.sources.length === 0 && request.platformSlug && request.platformSlug !== "tic-80" && (await sourcePluginIds(host, (await indexerChoice(host)).skip)).length > 0) return await fromSources(host, blobs, provider, request, options);
  // **Every source Ether fetches itself from archive.org carries the account** (ADR-0031): a
  // `range` URL, a container volume's URL. A `blobRef` and any other host are left alone, and so is
  // every source when no account is saved. Done here, once, so no tier can forget it.
  if (answer.sources.length === 0) return answer;
  return { ...answer, sources: await signSources(host, answer.sources) };
}

// @marketplace /** {@link resolveItem} by what the source plugins have. */
// @marketplace async function fromSources(host, blobs, provider, request, options) {
// @marketplace   const checked = preflight(request);
// @marketplace   if ("refused" in checked) return checked.refused;
// @marketplace   const answer = await resolveMarketplace(host, blobs, Array.isArray(provider) ? provider : [provider],
// @marketplace     request, checked.part, checked.expected, options, romMime(checked.part.rom), proofKey(checked.part),
// @marketplace     () => answerFromVerified(host, request), (proof, record) => rememberVerified(host.kv, proof, record),
// @marketplace     (index, search) => resolveTiers(host, blobs, search ? provider : [{ key: "places", candidates: async () => index.unproven() }], { ...request, index }, options));
// @marketplace   return { ...answer, sources: await signSources(host, answer.sources) };
// @marketplace }

/** What {@link resolveItem} takes besides the item. */
export interface ResolveOptions {
  now?: () => Date;
  /** The largest file this job may download, the owner's limit ({@link ownerLimits}); without it, any. */
  downloadLimit?: number;
  /**
   * Whether a stream the set index proves by digest (a loose file whose published SHA-1 is the
   * catalogue's, ADR-0032) may answer before the name tiers. A job preparing a lone file passes
   * true; one preparing a file of a zipped set does not, because that set streams only from
   * verified blobs (`setState`), so a stream would leave the disc unproved.
   */
  streams?: boolean;
  /**
   * Whether the archive.org set index may answer (tier 2). False when the operator turned the
   * Internet Archive source off: the index is archive.org's sets, so it is that source's data, and
   * the provider tiers below answer from whatever else is on.
   */
  index?: boolean;
}

/**
 * Whether the operator's account can reach an item the Internet Archive limits to signed-in users,
 * asked at most once per resolve, and only when such an item turns up.
 *
 * `reason` is what to say when it cannot (`needsAccountReason`). `signIn` false asks only whether
 * an account is saved, without signing in: a playback call has no time for a login, and the job
 * that does the download signs in itself.
 */
function accountAccess(host: Host, options: { signIn: boolean }): { reachable: () => Promise<boolean>; reason: (label: string) => Promise<string> } {
  let answer: Promise<boolean> | null = null;
  const reachable = (): Promise<boolean> =>
    (answer ??= (options.signIn
      ? sessionForSources(host, Date.now, { insist: true }).then((session) => session !== null)
      : accountConfigured(host)
    ).catch(() => false));
  const reason = async (label: string): Promise<string> => {
    const saved = await accountConfigured(host).catch(() => false);
    return needsAccountReason(label, saved ? (accountNote() ?? "the sign-in did not succeed") : null);
  };
  return { reachable, reason };
}

async function resolveTiers(
  host: Host,
  blobs: BlobStore,
  provider: ArchiveOrgProvider | readonly PlaybackProvider[],
  asked: ResolveRequest,
  options: ResolveOptions,
): Promise<ResolveResponse> {
  const limit = options.downloadLimit ?? Number.POSITIVE_INFINITY;
  const reasons: string[] = [];
  const now = () => (options.now?.() ?? new Date()).toISOString();

  const checked = preflight(asked);
  if ("refused" in checked) return checked.refused;
  const { part, expected } = checked;

  // One provider or several, in the order the caller wants them tried. The registry hands
  // over an ordered list — the sources whose bytes are verified first — and a single provider
  // still arrives as itself, so every existing caller is unchanged.
  const providers: readonly PlaybackProvider[] = Array.isArray(provider) ? provider : [provider];

  // The listed copy's decision, made once for every tier below, with a job's time (no deadline).
  const request = withListed(host, asked, part);

  // 1. Already verified and cached. Instant, and it is why a job's verdict makes every later
  //    play a blob read.
  const cached = await fromVerified(host, request, part);
  if (cached) return cached;

  // 2. **The collection index, before anything on the network.**
  //
  //    A KV read, where each tier below begins with an archive.org search (measured 1-3 s) and then
  //    wants to hash or download what it finds.
  //
  //    Two answers come out of here, and only one of them hashes anything:
  //      * a **small** archive is downloaded and the member checked, which is the digest-proven
  //        answer and costs a per-game `.zip` (measured medians 11 KiB and 324 KiB);
  //      * a **large** one is handed to Ether as a remote container, which streams the member
  //        out of archive.org by range without this plugin ever holding it.
  const indexed: IndexAnswer = options.index === false ? { kind: "none" } : await lookupIndex(host, blobs, request, part, expected, {
    limit,
    now,
    deadlineAt: Number.POSITIVE_INFINITY,
    // A job remembers what the digest buckets prove, for the next play (ADR-0032); it never offers a
    // container itself — that is playback's answer on a host that checks members.
    ...(options.streams === true ? { stream: { now: () => Date.parse(now()), members: false } } : {}),
  });
  if (indexed.kind === "verified") {
    return { sources: [indexed.source], reasons, ...(indexed.archive === undefined ? {} : { archive: indexed.archive }) };
  }
  if (indexed.kind === "stream") return { sources: indexed.sources, reasons: [...reasons, indexed.reason] };
  if (indexed.kind === "pending") return { sources: [], reasons: [...reasons, indexed.reason], pending: { platformSlug: indexed.platformSlug } };
  if (indexed.reason !== undefined) reasons.push(indexed.reason);

  // 3. Ask the provider for the file **by digest**, which is the tier that makes a
  //    disc image possible: no bytes move, and it does not depend on names agreeing —
  //    a MAME softlist and an archive.org item rarely spell a file the same way.
  //
  //    Measured cost: one search, 1-3 s.

  // **Items only signed-in users may download** (`sources/restricted.ts`): one KV read here, and the
  // account is asked about only when such an item turns up. A job signs in; with no account (or a
  // sign-in that failed) the item is passed over with a reason that says so, rather than downloaded
  // into a 401 or handed to Ether to fail at open.
  const restricted = await restrictedItems(host.kv);
  const account = accountAccess(host, { signIn: true });
  const isRestricted = (candidate: Candidate): boolean => restricted.has(candidate.identifier);
  const unreachable = async (candidate: Candidate): Promise<boolean> => isRestricted(candidate) && !(await account.reachable());

  let verified: Candidate | null | undefined;
  for (const candidate of providers) {
    // Only a provider that publishes digests can answer this tier. A catalogue row or a
    // directory listing has none, so asking would spend a search to learn nothing.
    if (candidate.verified === undefined) continue;
    try {
      verified = await candidate.verified(request.title, { sha1: part.sha1, crc32: part.crc32, size: part.size, ...(part.alt === undefined ? {} : { alt: part.alt }) }, {
        optical: request.optical ?? false,
        wanted: part.rom,
      });
    } catch (caught) {
      reasons.push(
        `${candidate.key}: search failed: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
      continue;
    }
    if (verified && (await unreachable(verified))) {
      reasons.push(await account.reason(`${verified.identifier}/${verified.name}`));
      verified = null;
      continue;
    }
    if (verified) break;
  }
  /** The answer from a file whose published digest is the catalogue's: its download, else a stream of it; null when neither serves. */
  const serveVerified = async (found: Candidate): Promise<ResolveResponse | null> => {
    let verified: Candidate | null = found;
    // Set when a download below was tried and did not verify, so the stream remembered after it is
    // offered by playback instead of deferred to a job that would fail again.
    let fetchFailed = false;
    if (isRestricted(verified) || (await jobFetches(host, verified.size ?? part.size))) {
      // **A restricted file is downloaded through the plugin when it fits**, which carries the login
      // and leaves a verified blob, rather than handed to Ether as a `range` URL whose keys then sit in
      // Ether's caches and go stale there. Too large for this call, it is still a signed `range`
      // source (`resolveItem`), which Ether streams with the account. **So is any other one the job may
      // download** (`fetchedByJob`): Ether's range read is about half a job's download (ADR-0067, ADR-0072).
      const size = verified.size ?? part.size;
      if (size !== null && size <= limit) {
        fetchFailed = true;
        const verdict = await acquire(blobs, expected, verified.url, {
          name: verified.name,
          mime: romMime(part.rom),
          label: `${verified.identifier}/${verified.name} (${isRestricted(verified) ? "signed in; " : ""}verified by downloading it)`,
        });
        if (verdict.ok) {
          if (proofKey(part)) await rememberVerified(host.kv, proofKey(part), { blob: verdict.digests.blob, size: verdict.digests.size, at: now(), ...fromUrl(verified.url) });
          return { sources: [verdict.source], reasons };
        }
        reasons.push(`${verified.identifier}/${verified.name}: ${verdict.reason}`);
        // Downloaded and not the catalogued file: known wrong, never streamed. A download that did not
        // complete says nothing about the bytes, and the provider's digest still stands.
        if (verdict.digests !== undefined) verified = null;
      }
    }
    // **A stream that failed to open is not offered again for a while** (`remote-streams.ts`): Ether
    // asked again straight after it was handed this URL, so the search's answer is set aside and the
    // tiers below look for a copy that can be downloaded and verified.
    const failedUrl = verified && part.sha1 ? await failedStreamUrl(host.kv, part.sha1, Date.parse(now())) : null;
    if (verified && failedUrl !== null && verified.url === failedUrl) {
      reasons.push(`${verified.identifier}/${verified.name}: matched by digest, but streaming it failed moments ago, so it is not offered again yet`);
      verified = null;
    }
    if (verified) {
      // **Remembered, so playback can answer it** (ADR-0032). Without this the job found the file,
      // answered a stream nobody received, and the next play deferred to the job again.
      if (part.sha1 && verified.size !== null) {
        await rememberRemote(host.kv, part.sha1, {
          url: verified.url,
          size: verified.size,
          identifier: verified.identifier,
          name: verified.name,
          how: verified.sha1 ? "sha1" : "crc32",
          at: Date.parse(now()),
          ...(fetchFailed ? { streamOnly: true as const } : {}),
          ...(altMatch(part, verified.sha1) ? { sha1: verified.sha1.toLowerCase() } : {}),
        });
      }
      return {
        sources: [{
          id: `verified:${verified.sha1 || verified.crc32}`,
          origin: "verified",
          pattern: "range",
          connections: RANGE_CONNECTIONS,
          mime: romMime(part.rom),
          ...(verified.size === null ? {} : { size: verified.size }),
          url: verified.url,
          // The provider's digest matched; the bytes at the URL were not hashed here. Declared for
          // Ether, which checks them as it streams (`streamedRange`): the matched dump's, when that was
          // another trusted source's checksum (`Part.alt`).
          ...matchedDigests(part, verified.sha1),
          ...streamedRange(),
          label: `${verified.identifier}/${verified.name} (verified by the provider's ${verified.sha1 ? "sha1" : "crc32"})`,
        }],
        reasons,
      };
    }
    return null;
  };
  const byDigest = verified ? await serveVerified(verified) : null;
  if (byDigest !== null) return byDigest;

  // 3b. No published digest matched. By name, then download and verify, under the size cap.
  // Every provider that can offer a file by name, concatenated in the caller's order. A
  // provider failing is not a reason to stop: one broken source must not take the others
  // down, and the reasons say which one failed.
  const candidates: Candidate[] = [];
  for (const source of providers) {
    if (source.candidates === undefined) continue;
    try {
      // `appendAll`, not `push(...)`: a spread is one call argument per element and the guest
      // refuses more than 65,535 — see `src/guest-limits.ts`. A provider answering with a large
      // candidate list would fail here at runtime and nowhere else.
      appendAll(
        candidates,
        await source.candidates(request.title, part.rom, {
          optical: request.optical ?? false,
        }),
      );
    } catch (caught) {
      reasons.push(`${source.key}: search failed: ${caught instanceof Error ? caught.message : String(caught)}`);
    }
    // Stop early once enough is in hand: the loop below downloads each one.
    if (candidates.length >= CANDIDATE_LIMIT) break;
  }
  if (candidates.length === 0) {
    reasons.push(`no provider publishes a digest matching ${part.rom}, and none holds a file of that name`);
  }

  for (const candidate of candidates) {
    // **A published digest is compared, not assumed wrong**: the digest search above may have failed
    // (a busy server) or not shown this file, and the name search then finds the file itself. One that
    // differs is the wrong file, and is not downloaded to learn it.
    if (digestMatches(part, candidate)) {
      if (candidate.url === verified?.url) continue;
      if (await unreachable(candidate)) {
        reasons.push(await account.reason(`${candidate.identifier}/${candidate.name}`));
        continue;
      }
      const answer = await serveVerified(candidate);
      if (answer !== null) return answer;
      continue;
    }
    if (candidate.sha1 || candidate.crc32) {
      reasons.push(`${candidate.identifier}/${candidate.name}: the published digest is not the catalogued file`);
      continue;
    }

    // 3c. Ask the **host** to hash the remote file (ether#534).
    //
    //     The bytes never enter the guest, so a file over the download limit is still verified. It
    //     runs before the size check below for that reason.
    //
    //     **An item only signed-in users may download is hashed signed** (`withArchiveAccount`):
    //     `http.hash` takes the headers (#660) and keeps them on archive.org's redirect to the
    //     storage node, a strict subdomain (#688). A refusal reads a 401, which is "unavailable",
    //     and the download below runs. With no account
    //     the candidate is passed over and the reason says why.
    if (isRestricted(candidate)) {
      if (await unreachable(candidate)) {
        reasons.push(await account.reason(`${candidate.identifier}/${candidate.name}`));
        continue;
      }
    }
    const hashed = isRestricted(candidate)
      ? await withArchiveAccount(host, candidate.url, async (auth) => await hashRemote(host, candidate.url, expected, auth)).catch(
          () => ({ kind: "unavailable" }) as const,
        )
      : await hashRemote(host, candidate.url, expected);
    // Proved and within this call's limit: a job's download, not a range stream (ADR-0067).
    const fetchedNow = hashed.kind === "match" && (await jobFetches(host, hashed.size)) && hashed.size <= limit;
    if (hashed.kind === "match" && fetchedNow) {
      const verdict = await acquire(blobs, expected, candidate.url, {
        name: candidate.name,
        mime: romMime(part.rom),
        label: `${candidate.identifier}/${candidate.name} (verified by downloading it)`,
      });
      if (verdict.ok) {
        if (proofKey(part)) await rememberVerified(host.kv, proofKey(part), { blob: verdict.digests.blob, size: verdict.digests.size, at: now(), ...fromUrl(candidate.url) });
        return { sources: [verdict.source], reasons };
      }
      reasons.push(`${candidate.identifier}/${candidate.name}: ${verdict.reason}; offered as a stream instead`);
    }
    if (hashed.kind === "match") {
      if (part.sha1) {
        await rememberRemote(host.kv, part.sha1, {
          url: candidate.url,
          size: hashed.size,
          identifier: candidate.identifier,
          name: candidate.name,
          how: "hashed",
          at: Date.parse(now()),
          // One the job may download reaches here only when its download above failed.
          ...(fetchedNow ? { streamOnly: true as const } : {}),
          ...(altMatch(part, hashed.digest) ? { sha1: hashed.digest } : {}),
        });
      }
      return {
        sources: [{
          id: `verified:${hashed.digest}`,
          origin: "verified",
          // Verified, and Ether fetches it: no blob on our side.
          pattern: "range",
          connections: RANGE_CONNECTIONS,
          mime: romMime(part.rom),
          size: hashed.size,
          url: candidate.url,
          label:
            `${candidate.identifier}/${candidate.name} ` +
            "(verified by hashing the remote file)",
          }],
        reasons,
      };
    }
    if (hashed.kind === "mismatch") {
      // A digest that differs is a known wrong file (`remoteDigestServer`).
      reasons.push(`${candidate.identifier}/${candidate.name}: ${hashed.reason}`);
      continue;
    }

    if (part.size !== null && part.size > limit) {
      reasons.push(
        `${candidate.identifier}/${candidate.name}: publishes no digest, and ${sizeWords(part.size)} is above the ` +
          `${sizeWords(limit)} your Download setting allows`,
      );
      continue;
    }

    const verdict = await acquire(blobs, expected, candidate.url, {
      name: candidate.name,
      label: `${candidate.identifier}/${candidate.name}`,
    });
    if (verdict.ok) {
      // Remember it, so the next request for this item does not download again.
      if (proofKey(part)) {
        await rememberVerified(host.kv, proofKey(part), {
          blob: verdict.digests.blob,
          size: verdict.digests.size,
          at: now(),
          ...fromUrl(candidate.url),
        });
      }
      return { sources: [verdict.source], reasons };
    }
    reasons.push(`${candidate.identifier}/${candidate.name}: ${verdict.reason}`);
  }

  // 4. Look inside the provider's archives. Two ways to find one, and the cheap one
  //    first: the **collection index**, which is a name lookup, then a live wrapper
  //    search for anything the index does not cover.
  //
  //    A whole No-Intro collection ships one game per `.zip`, and excluding wrappers
  //    throws those items away — but a ZIP's member digests are not published, so this
  //    costs a download of the archive. Per-game archives are small (measured: 11 KiB
  //    and 324 KiB medians), so it fits.
  //
  //    A member is checked against the record's SHA-1, or its CRC32 beside a size, as the host
  //    extracts and hashes it (`archive.extract`, ether#548): that is what makes a disc platform —
  //    whose DAT publishes SHA-1 and often no CRC32 at all — servable from an archive.
  const archives: Candidate[] = [];
  for (const source of providers) {
    if (source.wrappers === undefined) continue;
    try {
      appendAll(
        archives,
        await source.wrappers(request.title, {
          optical: request.optical ?? false,
          wanted: part.rom,
          ...(request.platformSlug === undefined ? {} : { platformSlug: request.platformSlug }),
        }),
      );
    } catch (caught) {
      reasons.push(`${source.key}: archive search failed: ${caught instanceof Error ? caught.message : String(caught)}`);
    }
    if (archives.length >= CANDIDATE_LIMIT) break;
  }

  for (const candidate of archives) {
    if (await unreachable(candidate)) {
      reasons.push(await account.reason(`${candidate.identifier}/${candidate.name}`));
      continue;
    }
    if (candidate.size !== null && candidate.size > limit) {
      reasons.push(
        overOwnerLimits(`${candidate.identifier}/${candidate.name}`, candidate.size, null, await ownerLimits(host)) ??
          `${candidate.identifier}/${candidate.name}: the archive itself is above the inline limit (${sizeWords(candidate.size)}, over the ${sizeWords(limit)} this call may download)`,
      );
      continue;
    }
    // **The file alone out of its ZIP** (ether#1618): the host reads the ZIP's directory and only this
    // member's bytes, so an En-ROMs disc costs its own size, not its ZIP's (ADR-0106). A job's work:
    // Ether refuses a member download from a playback call.
    const zipMember = candidate.zipMember;
    if (zipMember !== undefined) {
      const label = `${candidate.identifier}/${candidate.name}`;
      const verdict = await verifyZipMember(blobs, expected, zipMember.zip, zipMember.member, {
        name: candidate.name,
        mime: romMime(part.rom),
        label: `${label} (taken alone out of its ZIP, verified)`,
      });
      if (verdict.ok) {
        if (proofKey(part)) await rememberVerified(host.kv, proofKey(part), { blob: verdict.blob, size: verdict.size, at: now(), ...fromUrl(candidate.url) });
        return { sources: [verdict.source], reasons };
      }
      reasons.push(`${label}: ${verdict.reason}`);
      continue;
    }
    const inZip = candidate.inZip;
    const verdict = await verifyInArchive(blobs, expected, candidate.url, {
      name: candidate.name,
      member: part.rom,
      ...(request.siblings === undefined ? {} : { siblings: request.siblings }),
      label: `${candidate.identifier}/${candidate.name}`,
      ...(inZip === undefined ? {} : { fetch: async () => await rangedZipMember(host, blobs, inZip.zip, inZip.member, candidate.name) }),
    });
    if (verdict.ok) {
      if (proofKey(part)) {
        await rememberVerified(host.kv, proofKey(part), {
          blob: verdict.blob,
          size: verdict.size,
          at: now(),
          ...fromUrl(candidate.url),
        });
      }
      return {
        sources: [verdict.source],
        reasons,
        archive: { url: candidate.url, name: candidate.name, label: `${candidate.identifier}/${candidate.name}` },
      };
    }
    reasons.push(`${candidate.identifier}/${candidate.name}: ${verdict.reason}`);
  }

  // 5. Nothing left. Every tier has run, and the reasons say what each one found. A file only its name
  //    vouches for is not offered (ADR-0121).
  //
  //    A remote container for a large indexed archive is **not** here: it is the first thing tried
  //    (see `lookupIndex`), because it is a KV read and everything in this function below that is a
  //    network search. Answering it last is what made a cold request time out having found nothing.
  return { sources: [], reasons };
}

/**
 * A trusted set's copy (ADR-0049): the one member of the archive whose name is confidently the
 * catalogued file's, or why there is none. A member in the catalogue's own format is served as itself;
 * one in another (an RVZ for an ISO) is served as the **whole archive**, so the client unpacks it
 * under its own name and its emulator reads the format it is (Argosy unpacks a disc platform's zip,
 * `ZipExtractor`, and so does Grout). Remembered by the catalogue's SHA-1 for the next play.
 */
async function chooseTrusted(
  host: Host,
  blobs: BlobStore,
  archive: { blob: string; size: number; members: ReadonlyArray<{ name: string; size: number; index: number }> },
  indexed: { identifier: string; name: string },
  catalogue: { title: string; rom: string; platformSlug: string },
  part: Part,
  label: string,
  /** Whether the archive may be served whole: asked only when its member is another format (`servesWhole`). */
  mayServeWhole: () => Promise<boolean>,
): Promise<PlayableSource | { held: string } | string> {
  const fits = archive.members.filter((member) => member.size > 0 && trustedMatch(catalogue, baseOf(member.name)) === null);
  if (fits.length === 0) {
    const why = archive.members.slice(0, 2).map((member) => trustedMatch(catalogue, baseOf(member.name)) ?? member.name);
    return `no member is confidently this game (${why.join("; ")})`;
  }
  if (fits.length > 1) return `${fits.length} members match by name, so none is chosen`;
  const member = fits[0]!;
  const sameFormat = extensionOf(member.name) === extensionOf(part.rom);
  // **Not whole under a listing that names another file** (#5): the archive holds the game, so it is
  // neither noted absent nor remembered, and the play falls to the next source.
  if (!sameFormat && !(await mayServeWhole())) {
    return { held: `it holds ${baseOf(member.name)}, which would be served as the whole archive, and is not served under a listing that names ${part.rom} (ADR-0070)` };
  }
  let blob = archive.blob;
  let size = archive.size;
  let name = indexed.name;
  if (sameFormat) {
    const extracted = await blobs.extract(archive.blob, member);
    blob = extracted.ref;
    size = extracted.size;
    name = baseOf(member.name);
  }
  const served = sameFormat ? romMime(part.rom) : archiveMime(indexed.name);
  const origin = `${archiveOrigin(indexed)}${sameFormat ? "" : ` (${baseOf(member.name)} inside)`}`;
  await rememberTrusted(host, part.sha1, { blob, size, name, mime: served, origin, at: new Date().toISOString() });
  console.log(`[trusted] ${catalogue.title}: ${origin}, matched by name in a trusted set (${label})`);
  return {
    id: `trusted:${part.sha1}`,
    origin: "trusted",
    pattern: "download",
    mime: served,
    size,
    blobRef: blob,
    // @full-only
    label: `from a trusted r-Roms set, ${origin}; matched by name, not by the catalogue's checksum`,
    // @end-full
    // @marketplace label: `from a trusted set, ${origin}; matched by name, not by the catalogue's checksum`,
  };
}

/**
 * What our own index can say about one item.
 *
 * - **`verified`** — an archive whose member's bytes match the catalogue: a blob on disk, proven,
 *   and the next request is instant.
 * - **`pending`** — the answer needs a job's time: the platform has no index buckets yet, or the
 *   archive is larger than this call can download and hash.
 * - **`none`** — nothing indexed, or the entry could not be used. `reason` carries what happened so
 *   the answer can explain itself; a job carries on to the network tiers.
 *
 * Never an unverified stream from the index: a compressed member too large to check makes Ether cache
 * the whole volume inside kind-media's 30 s (ether#573), and it fails at play time.
 */
type IndexAnswer =
  | { kind: "verified"; source: PlayableSource; archive?: ArchiveOrigin }
  /**
   * There is nothing to answer from yet, and a job could build it.
   *
   * The caller turns this into Ether's pending reply (v0.3.13, ether#533):
   * `{pending: true, retryInMs, job}`, which the host retries within a 25 s Play attempt without
   * counting it as a failure. That is the supported way to defer resolver work.
   */
  | { kind: "pending"; platformSlug: string; reason: string }
  /**
   * Sources Ether streams from archive.org itself (ADR-0032): a loose file the digest buckets prove,
   * or, on a host that checks declared digests, the archive holding the member.
   */
  | { kind: "stream"; sources: PlayableSource[]; reason: string }
  | { kind: "none"; reason?: string };

/** What `lookupIndex` may stream, when the caller allows streams at all. */
interface StreamOptions {
  now: () => number;
  /** Offer an archive member as a `container` with declared digests, which Ether checks (ether#642). */
  members: boolean;
}

/**
 * Look the item up in this platform's collection index and decide how to serve it.
 *
 * `limit` is what the caller's *time* budget can download: an archive under it is downloaded and
 * checked here, and one over it is left to a job (`pending`) or reported (`none`). Without the
 * split, a disc platform downloaded a 400 MB set on every request into a 5 s deadline and produced
 * nothing.
 */
async function lookupIndex(
  host: Host,
  blobs: BlobStore,
  request: { title: string; platformSlug?: string; siblings?: readonly string[]; listed: ListedDecision; index?: FileIndex },
  part: Part,
  expected: Expected,
  options: { limit: number; now: () => string; deadlineAt: number; mayDefer?: boolean; stream?: StreamOptions },
): Promise<IndexAnswer> {
  const platformSlug = request.platformSlug ?? "";
  if (!platformSlug) return { kind: "none" };

  // **A playback call starts a host call only when the rest of the budget covers it**
  // (`VIEWER_INDEX_READ_MS`). The index read is the first of them: a bucket read measured 1.6 s on
  // `arcade`, and started with less left it ran the call past its deadline, which v0.3.16 counts as
  // a crash. The job has the time, and the retry answers from what it leaves behind.
  const viewer = options.mayDefer === true;
  const indexReadFits = (): boolean => !viewer || Date.now() + VIEWER_INDEX_READ_MS < options.deadlineAt;
  const noTimeToRead = (): IndexAnswer => ({
    kind: "pending",
    platformSlug,
    reason: `this playback request has too little time left to read the ${platformSlug} index, so the item is being prepared`,
  });
  if (!indexReadFits()) return noTimeToRead();

  const indexer = request.index ?? ownIndex(host);

  // **Decide about buckets before looking anything up.** A platform with no buckets has only the
  // whole-index fallback, and on a viewer path that scan consumes the entire budget: measured, a
  // cold `gb` lookup found the right 7z and then had no time left to verify it, so the reply was
  // "nothing found" for an item the index held. Building the buckets is guaranteed to make the next
  // attempt cheap, so the honest answer is "not yet" — and Ether retries it within the Play.
  const readiness = await indexer.readiness(platformSlug);
  if (options.mayDefer === true && readiness === "none") {
    return {
      kind: "pending",
      platformSlug,
      reason: `${platformSlug} has no per-key index yet, so it is being built for this item`,
    };
  }

  // **The digest buckets first** (ADR-0032): a loose file whose published SHA-1 is the catalogue's is
  // the file, by any name, and Ether streams it with nothing downloaded. One `kv.get`, and one blob
  // read only on a platform whose sets have such files at all; a miss costs nothing more and the
  // name lookup below runs as before. Not started without a read's worth of time left.
  if (options.stream !== undefined && part.sha1 && readiness !== "none" && indexReadFits()) {
    const streamed = await streamFromDigest(host, platformSlug, part, expected, options.stream, viewer, request.title, request.listed, indexer);
    if (streamed !== null) return streamed;
  }

  // **Then a pack's loose member by CRC-32 and size** (ADR-0100): one `kv.get` already read, and one blob
  // read only on a platform whose packs hold loose members at all.
  if (part.crc32.trim() !== "" && part.size !== null && readiness !== "none" && indexReadFits()) {
    const packed = await fromPackedMember(host, blobs, { title: request.title, platformSlug, siblings: request.siblings }, part, expected, { ...options, viewer, indexer });
    if (packed !== null) return packed;
  }

  // **A one-file game reads the archive the listed copy's decision chose** (ADR-0070), so the archive a
  // play serves whole is the one its listing names. With no archive chosen, the index is looked up by
  // name as before: its archive may still hold the file by checksum, or a member in the catalogue's
  // own format. One file of several is found in its set's shape (`ofSet`), which the decision is not for.
  const onePart = (request.siblings?.length ?? 0) <= 1;
  const listed = onePart ? await request.listed() : null;
  if (listed === "out-of-time") return noTimeToRead();
  // A loose image chosen (an Xbox game's XISO) is no archive to read here: its ticket serves it
  // (`listedCopySource`), and this tier reads the index's archive for the catalogue's own file.
  const indexed =
    listed?.kind === "quicker" && listed.archive.kind !== "xiso"
      ? { identifier: listed.archive.identifier, name: listed.archive.name, url: listed.archive.url, size: listed.archive.size }
      : await indexer.archive(host, platformSlug, request.title, part.rom, indexReadFits, !onePart, part.kind ?? null, part.sets ?? []);
  if (indexed === "out-of-time") return noTimeToRead();
  if (indexed === null) {
    // **A miss in a partial index is not an answer** (ADR-0023). It holds the sets a play read
    // until it found its own title, so this item may be in a set not read yet: the job reads on
    // until it is found or every set is read, and only a complete index can say "not there".
    if (options.mayDefer === true && readiness === "partial") {
      return {
        kind: "pending",
        platformSlug,
        reason: `${platformSlug}'s index is still being built and has not reached ${part.rom} yet, so it is read on for this item`,
      };
    }
    // **A miss because the index was evicted is not an answer either.** The lookup drops the pointers
    // of an index whose blobs are gone (`CollectionIndexer.lookup`, `load`), and answers no match.
    // Measured on v0.3.16: that "not there" reached Ether as a 409, which it cached, so a game the
    // index held answered 409 for a minute before the next play found no index and deferred.
    if (options.mayDefer === true && readiness !== "none" && (await indexer.readiness(platformSlug)) === "none") {
      return {
        kind: "pending",
        platformSlug,
        reason: `${platformSlug}'s index was evicted from the cache, so it is being rebuilt for this item`,
      };
    }
    return { kind: "none", reason: `nothing in the ${platformSlug} index is named like ${part.rom}` };
  }
  const label = `${indexed.identifier}/${indexed.name}`;

  // **An archive only signed-in users may download needs the account** (`sources/restricted.ts`).
  // Without one, deferring to a job would only end in a 401 and a play that retries until Ether
  // gives up, so the answer is "no" with the reason. A playback call asks only whether an account
  // is saved (it has no time to sign in); the job, which downloads, signs in and checks that too.
  if ((await restrictedItems(host.kv)).has(indexed.identifier)) {
    const account = accountAccess(host, { signIn: !viewer });
    if (!(await account.reachable())) return { kind: "none", reason: await account.reason(label) };
  }

  // **An archive already read in full without the file is not downloaded again** (`noteAbsent`):
  // the answer is "not here", so a play is not deferred to the same failing job on every retry, and
  // the providers after the index (Minerva) are asked.
  // **A trusted set's copy is chosen by name** (ADR-0049): r-Roms names the set and the archive's name
  // is confidently this game's, so a member without the catalogue's checksum may still be served.
  const catalogueNames = { title: request.title, rom: part.rom, platformSlug };
  // Read only once a copy has failed the checksum: the r-Roms index is a blob read, not on every play.
  let trustedAnswer: boolean | undefined;
  const isTrusted = async (): Promise<boolean> =>
    (trustedAnswer ??= trustedArchive(catalogueNames, indexed.name) === null && (await indexer.trusted(host, platformSlug)).has(indexed.identifier));
  // Noted only once the archive is known to hold no copy of this game: no member with the checksum,
  // and for a trusted set's archive, no member confidently this game by name either (below).
  // One that could not be read is passed by the same way, for a wait that grows (`noteUnread`).
  const passed = part.sha1 ? await passedBy(host.kv, part.sha1, indexed.url, Date.parse(options.now())) : null;
  if (passed !== null) return { kind: "none", reason: `${label}: ${passed}` };

  // **Refused before anything is downloaded, naming the owner's setting** (ADR-0065, decision 3).
  // The catalogue's size is the wanted file's only when the copy must match the catalogue's
  // checksum: a trusted set's copy chosen by name may be a smaller format (an RVZ for an ISO), so
  // its size is not known and it is left to Ether. Asked only when the size alone would refuse.
  const overLimits = async (): Promise<string | null> => {
    const limits = await ownerLimits(host);
    const known = part.size !== null && part.size !== undefined && part.size > limits.member && !(await isTrusted()) ? part.size : null;
    return overOwnerLimits(label, indexed.size, known, limits);
  };

  if (indexed.size > options.limit) {
    // **A large archive is a job's work, not a viewer's.** Measured on a 215 MB 3DO set: the
    // remote-container source below resolved in 43 ms and then failed at play time with
    // `kindstream: cache container volume 0: context deadline exceeded`, because a *compressed*
    // member makes Ether cache the whole volume first (ether#573) — 215 MB inside kind-media's
    // 30 s. Offering it is therefore a promise the host cannot keep.
    //
    // Deferring gets the same item playable and keeps the promise: the job downloads and hashes the
    // archive with a job's budget and remembers the verdict, so the next play is a blob read. The
    // first attempt costs the download, which is honest, and every later one does not.
    if (options.mayDefer === true) {
      // **On a host that checks members, Ether streams it instead** (ADR-0032, part C).
      const member = await streamMember(host, indexed, part, label, options.stream);
      if (member !== null) return member;
      // **Pending only for what a job can do.** An archive over a job's own limit is refused there
      // too, so "being downloaded now" was untrue: the job ended, the next play said it again, and a
      // held download waited out its whole wait on nothing while the release source, which answers
      // only once nothing is pending, was never asked.
      const refusal = await overLimits();
      if (refusal !== null) return { kind: "none", reason: refusal };
      return {
        kind: "pending",
        platformSlug,
        reason:
          `${label} is ${sizeWords(indexed.size)}, more than a playback request can check, so it is ` +
          "being downloaded and verified now",
      };
    }
    return {
      kind: "none",
      reason: (await overLimits()) ?? `${label} is ${sizeWords(indexed.size)}, over the ${sizeWords(options.limit)} this call may download and hash`,
    };
  }
  // A job that reaches the archive without a play having refused it first (its index built by the
  // same job, or a hint) is told the same before it downloads.
  const refusedFirst = await overLimits();
  if (refusedFirst !== null) return { kind: "none", reason: refusedFirst };

  // Only an archive the host can open is worth downloading; `archive.list`/`archive.open` handle
  // ZIP, 7z and RAR (Ether v0.3.12, #502), which between them cover essentially every ROM set.
  // A format outside those three is not indexed at all, so reaching here with one means the entry
  // is newer than this build — say so rather than pretending the archive was checked.
  if (!/\.(zip|cbz|7z|cb7|rar|cbr)$/i.test(indexed.name)) {
    return {
      kind: "none",
      reason: `${label}: ${indexed.size} bytes of ${extensionOf(indexed.name) || "archive"}, which ` +
        "this adapter cannot open to check a member",
    };
  }

  const pack = packZipMember(indexed.name);
  const check = async (url: string, fetch?: () => Promise<{ blob: string; size: number }>) =>
    await verifyInArchive(blobs, expected, url, {
      name: indexed.name,
      member: part.rom,
      ...(request.siblings === undefined ? {} : { siblings: request.siblings }),
      label,
      deadlineAt: options.deadlineAt,
      // **A playback call checks only a copy already in the cache, one bounded step at a time.** A
      // download's cost is the network's, so no remaining budget covers it: it is a job's work. The
      // same pattern as a zipped set's file (`resolveKindsItem`) — measured live on v0.3.16, a
      // playback call that fetched overran its five seconds every time, and Ether disabled the plugin.
      ...(viewer ? { cachedOnly: true, stepMs: VIEWER_ARCHIVE_STEP_MS } : {}),
      ...(fetch === undefined ? {} : { fetch }),
    });
  // **One file of a large ZIP is read by range** (`ranged-zip.ts`): the ZIP's directory names the
  // member with the catalogue's CRC-32 and size, and its bytes alone are fetched, not the archive.
  // Kept apart from the whole archive's copy (`#` and the file), since it holds one member. When the
  // directory holds no such member, the member is too large, or it fails its SHA-1, the archive is
  // fetched and checked whole, as it always was.
  const byRange =
    pack === null && !viewer && isZip(indexed.name) && indexed.size >= RANGED_ARCHIVE_MIN_BYTES && part.size !== null && part.crc32.trim() !== "";
  let verdict = byRange ? await rangedMember(host, blobs, indexed.url, part, expected, { name: indexed.name, label, check }) : null;
  if (verdict === null || (!verdict.ok && verdict.deferred !== true)) {
    verdict = await check(indexed.url, pack === null ? undefined : async () => await extractedOrRanged(host, blobs, indexed, pack));
  }
  if (!verdict.ok) {
    // **Not checked is not a verdict.** "We could not check it" and "we checked it and it is
    // wrong" are different statements, and only the first may be retried with more time. Measured:
    // a 93 KB archive could not be fetched and hashed inside the viewer's remaining ~700 ms, so
    // the item was reported as having no source at all — while the same work takes a second with a
    // job's budget.
    if (viewer && verdict.deferred === true) {
      const member = await streamMember(host, indexed, part, label, options.stream);
      if (member !== null) return member;
      return {
        kind: "pending",
        platformSlug,
        reason: `${label} has to be downloaded or checked at more length than a playback request allows, so it is being verified now`,
      };
    }
    // **No member with the checksum is not "not this game" for a trusted set's archive** (#4): a copy
    // in another format (an RVZ for an ISO) never has it, and is chosen by name. Noted absent only
    // when no member is this game either, since the note is what makes the RomM listing and the
    // download pass the archive by (`oneFileDownload`); noted after the choice, it turned a game
    // listed as its archive back to the proven file while the remembered copy still answered.
    const absent = async (): Promise<void> => {
      if (verdict.absent === true && part.sha1) {
        await noteAbsent(host.kv, part.sha1, indexed.url, Date.parse(options.now()), verdict.archive === undefined ? verdict.reason.slice(0, 160) : `it was read in full and holds no member that is ${part.rom}`);
      }
    };
    if (verdict.unread === true && !viewer) await noteUnread(host.kv, part.sha1, indexed.url, verdict.reason, Date.parse(options.now()));
    if (verdict.absent === true && verdict.archive !== undefined && part.sha1 && (await isTrusted())) {
      const mayServeWhole = async (): Promise<boolean> => listed === null || servesWhole(listed, indexed);
      const chosen = await chooseTrusted(host, blobs, verdict.archive, indexed, catalogueNames, part, label, mayServeWhole);
      if (typeof chosen === "object" && "held" in chosen) return { kind: "none", reason: `${label}: ${chosen.held}` };
      if (typeof chosen !== "string") return { kind: "verified", source: chosen };
      await absent();
      return { kind: "none", reason: `${label}: ${verdict.reason}; as a trusted set's copy: ${chosen}` };
    }
    await absent();
    return { kind: "none", reason: `${label}: ${verdict.reason}` };
  }

  if (proofKey(part)) {
    await rememberVerified(host.kv, proofKey(part), { blob: verdict.blob, size: verdict.size, at: options.now(), ...fromUrl(indexed.url) });
  }
  if (part.sha1 && !viewer) await forgetUnfetched(host.kv, part.sha1, indexed.url);
  return { kind: "verified", source: verdict.source, archive: { url: indexed.url, name: indexed.name, label } };
}

/**
 * A pack's loose member with the catalogue's CRC-32 and size (ADR-0100), read out of the pack ZIP by range
 * and verified like any archive's member: a job's work, and the verified copy it leaves is what the next
 * play serves. **A playback call serves a pack's member at once** when its directory's evidence
 * and its name are the file's (ADR-0107, `intake/early-pack.ts`), as a `container` source Ether checks
 * against the catalogue's digests before serving it; otherwise it answers pending. Null when the index
 * holds no such member, every one is remembered bad or needs an account that cannot be reached, or each
 * fails its check: the name lookup is then asked as before. A member whose bytes the job compared and
 * found not to be the file is remembered bad, and never offered again.
 */
async function fromPackedMember(
  host: Host,
  blobs: BlobStore,
  game: { title: string; platformSlug: string; siblings?: readonly string[] | undefined },
  part: Part,
  expected: Expected,
  options: { now: () => string; deadlineAt: number; viewer: boolean; stream?: StreamOptions; indexer: FileIndex },
): Promise<IndexAnswer | null> {
  const { platformSlug } = game;
  const library = new BlobStore(host, LIBRARY_KEY);
  // The bucket read one byte before it is believed: an evicted index's members are not offered.
  const held = async (ref: string): Promise<boolean> => toBytes(await host.cache.read(ref, { offset: 0, length: 1 })).length > 0;
  const entries = await options.indexer.lookupPackedAll(platformSlug, part.crc32, part.size!, library, held);
  const bad = await badPackMembers(host.kv, proofKey(part));
  const restricted = await restrictedItems(host.kv);
  const usable: PackedEntry[] = [];
  for (const entry of entries) {
    if (packZipMember(entry.name) === null || bad.has(packOrigin(entry))) continue;
    if (restricted.has(entry.identifier) && !(await accountAccess(host, { signIn: !options.viewer }).reachable())) continue;
    usable.push(entry);
  }
  if (usable.length === 0) return null;
  if (options.viewer) {
    const early = await earlyPackAnswer(host, game, part, usable, bad, options);
    if (early !== null) return early;
    return { kind: "pending", platformSlug, reason: `${packOrigin(usable[0]!)} is read out of its pack by range and verified by a job` };
  }
  for (const entry of usable) {
    const pack = packZipMember(entry.name)!;
    const label = packOrigin(entry);
    const verdict = await rangedMember(host, blobs, itemFileUrl(entry.identifier, pack.zip), part, expected, {
      name: entry.name,
      label,
      check: async (url, fetch) =>
        await verifyInArchive(blobs, expected, url, {
          name: entry.name,
          member: part.rom,
          label,
          deadlineAt: options.deadlineAt,
          ...(fetch === undefined ? {} : { fetch }),
        }),
    });
    if (!verdict.ok) {
      console.log(`[packed] ${label}: ${verdict.reason}`);
      // **Compared and not the file** (the bytes were read: `digests`, or every member read, `absent`):
      // remembered for good, so neither a play nor a job offers it again. A read that failed says
      // nothing about the bytes, and is not remembered.
      if (verdict.deferred !== true && (verdict.digests !== undefined || verdict.absent === true)) await rememberBadPackMember(host.kv, proofKey(part), label);
      continue;
    }
    if (proofKey(part)) await rememberVerified(host.kv, proofKey(part), { blob: verdict.blob, size: verdict.size, at: options.now(), from: "Internet Archive" });
    return { kind: "verified", source: verdict.source };
  }
  return null;
}

/**
 * A playback call's answer from a pack's member (ADR-0107), or null to answer pending: only on a
 * host that checks members with streams open for this file (`StreamOptions.members`), for a one-file
 * game (a set's files are each the job's, and served together), and when `choosePackMember` finds a
 * member. Offered through `offerStream`, so a failed open holds streams back and hands the file to the job.
 */
async function earlyPackAnswer(
  host: Host,
  game: { title: string; platformSlug: string; siblings?: readonly string[] | undefined },
  part: Part,
  entries: readonly PackedEntry[],
  bad: ReadonlySet<string>,
  options: { stream?: StreamOptions },
): Promise<IndexAnswer | null> {
  if (options.stream === undefined || !options.stream.members) return null;
  if ((game.siblings?.length ?? 0) > 1) return null;
  const choice = choosePackMember(game, part, entries, { bad });
  if ("refused" in choice) {
    console.log(`[early-pack] ${game.title}: not served early (${choice.refused})`);
    return null;
  }
  const source = earlyPackSource(part, choice, romMime(part.rom));
  const url = source.container!.volumes[0]!.url!;
  const offered = await offerStream(host, part.sha1, [source], { identifier: choice.entry.identifier, url, now: options.stream.now() });
  if ("reason" in offered) return null;
  console.log(`[early-pack] ${game.title}: ${packOrigin(choice.entry)} served at once, Ether checking its SHA-1, CRC-32 and size`);
  return {
    kind: "stream",
    sources: offered.sources,
    reason:
      `${packOrigin(choice.entry)}: a pack's member whose directory CRC-32 and size are the catalogue's, served ` +
      "out of the pack at once; Ether checks the catalogue's SHA-1, CRC-32 and size before serving it and refuses another file (ADR-0107)",
  };
}

/**
 * The file of a ZIP at `zipUrl` whose directory holds it by the catalogue's CRC-32 and size, taken alone
 * and verified (ADR-0092, ADR-0106): by the host when it can name the member (ether#1618), else read by
 * the guest into a one-entry ZIP that `check` verifies like any archive (kept apart from the whole
 * archive's copy, `#` and the file). A failed read is a rejection, so the caller falls back to the
 * whole archive.
 */
async function rangedMember(
  host: Host,
  blobs: BlobStore,
  zipUrl: string,
  part: Part,
  expected: Expected,
  options: {
    name: string;
    label: string;
    check: (url: string, fetch?: () => Promise<{ blob: string; size: number }>) => Promise<MemberVerdict>;
  },
): Promise<MemberVerdict> {
  let found: Awaited<ReturnType<typeof rangedMemberArchive>>;
  try {
    found = await rangedMemberArchive(host, blobs, zipUrl, { rom: part.rom, crc32: part.crc32, size: part.size! }, options.name);
  } catch (caught) {
    return { ok: false, reason: `${options.label}: its directory could not be read by range: ${caught instanceof Error ? caught.message : String(caught)}` };
  }
  if (found === null) return { ok: false, reason: `no member of ${options.label} the guest can read has the catalogue's CRC-32 and size` };
  if ("member" in found) {
    const verdict = await verifyZipMember(blobs, expected, zipUrl, found.member, {
      name: options.name,
      label: `${options.label} (${found.member} taken alone out of it, verified)`,
    });
    if (verdict.ok || verdict.digests !== undefined || verdict.absent === true || verdict.deferred === true) return verdict;
    const read = await found.fallback().catch(() => null);
    if (read === null) return verdict;
    return await options.check(`${zipUrl}#${encodeURIComponent(part.rom)}`, async () => read);
  }
  const read = found;
  return await options.check(`${zipUrl}#${encodeURIComponent(part.rom)}`, async () => read);
}

/**
 * A pack member (ADR-0041) from archive.org's extraction of it, or, when the extractor answers 503, read
 * from the pack ZIP by range. Measured 2026-12-17: the extractor refuses every member of the 2012
 * Commodore PET pack, whose folder has a doubled space its listing collapses (`packs.ts`).
 */
async function extractedOrRanged(
  host: Host,
  blobs: BlobStore,
  indexed: { identifier: string; name: string; url: string },
  pack: { zip: string; member: string },
): Promise<{ blob: string; size: number }> {
  try {
    return await blobs.fetch(indexed.url, indexed.name, { temporary: true });
  } catch (caught) {
    if (!/\bHTTP 503\b/.test(caught instanceof Error ? caught.message : String(caught))) throw caught;
    return await rangedZipMember(host, blobs, itemFileUrl(indexed.identifier, pack.zip), pack.member, indexed.name);
  }
}

/**
 * The largest archive member offered as a `container` stream (ADR-0032, part C): 64 MiB.
 *
 * **Why a cap, when the host checks the member either way.** Ether v0.3.17 reads a member that fits
 * `maxBytes` (the plugin's download and archive grants, then the library's limit) into its cache and checks it **before serving a byte**,
 * and extracts a compressed one into the cache the same way (`applyDigests`, `ExtractMember`), all
 * inside the open of the client's request. Measured from here, archive.org serves 1.0–2.6 MB/s, and a
 * 215 MB archive whose open had to fetch it whole failed live with `context deadline exceeded`. So a
 * large member would not stream: it would fail its first open, be held back (`remote-streams.ts`),
 * and be downloaded by the job anyway, one failed play later. v0.3.17 bounds each candidate's open
 * at 30 s (ADR-0033), and part C measured a 16 MiB member at 27.5 s, so the cap is 8 MiB, about half
 * that. It was 64 MiB, which assumed the client's own timeout was the only bound. Raise it only on a
 * live measurement of a v0.3.17 open.
 */
export const STREAM_MEMBER_BYTES = 8 * 1024 * 1024;

/**
 * A loose file the platform's digest buckets prove, as a stream (ADR-0032, part B).
 *
 * Playback (`viewer`) offers it, signed from a held session when the item needs one, and notes the
 * offer; a job remembers it for the next play. Null when the buckets hold no such SHA-1, when the URL
 * failed to stream moments ago, or when a playback call cannot sign a restricted item.
 */
async function streamFromDigest(
  host: Host,
  platformSlug: string,
  part: Part,
  expected: Expected,
  stream: StreamOptions,
  viewer: boolean,
  title: string,
  decided: ListedDecision,
  indexer: FileIndex,
): Promise<IndexAnswer | null> {
  // The catalogue's SHA-1 first, then another trusted source's for the same file (`Part.alt`).
  let entry: Awaited<ReturnType<typeof indexer.lookupDigest>> = null;
  let matchedSha1 = part.sha1;
  for (const sha1 of acceptedSha1s(expected)) {
    entry = await indexer.lookupDigest(platformSlug, sha1, new BlobStore(host, LIBRARY_KEY));
    if (entry !== null) {
      matchedSha1 = sha1;
      break;
    }
  }
  if (entry === null) return null;
  // **The quickest load, not the strongest proof** (ADR-0050). A file the job may download is downloaded
  // before it plays, at archive.org's rate; a trusted set's copy of the same game on archive.org comes at
  // the same rate, so the smaller one plays sooner. A Wii ISO is 4.7 GB, its RVZ often under half.
  const byJob = await jobFetches(host, entry.size);
  if (byJob) {
    const listed = await decided();
    if (listed === "out-of-time") {
      return viewer ? { kind: "pending", platformSlug, reason: `${part.rom}: no time was left to decide which copy is listed, so the item is being prepared` } : null;
    }
    if (listed.kind === "quicker") {
      const quicker = listed.archive;
      console.log(`[quickest] ${title}: ${quicker.identifier}/${quicker.name} (${quicker.size} bytes, trusted), ${provenWords(quicker)}`);
      return null;
    }
  }
  let streamOnly = false;
  // @marketplace if (!byJob && indexer.published !== undefined) {
  // @marketplace   if (viewer) return { kind: "pending", platformSlug, reason: `${entry.identifier}/${entry.name} is looked up by a job before it plays` };
  // @marketplace   if (!(await indexer.published(entry.identifier, entry.name, matchedSha1))) return null;
  // @marketplace }
  if (byJob) {
    // Downloaded and verified by the job, not streamed by range (ADR-0067).
    const label = `${entry.identifier}/${entry.name}`;
    if (viewer) return { kind: "pending", platformSlug, reason: `${label} is downloaded and verified by a job, which is far faster than Ether's range read` };
    const verdict = await acquire(new BlobStore(host, LIBRARY_KEY), expected, downloadUrl(entry.identifier, entry.name), {
      name: entry.name,
      mime: romMime(part.rom),
      label: `${label} (verified by downloading it)`,
    });
    if (verdict.ok) {
      await rememberVerified(host.kv, part.sha1, { blob: verdict.digests.blob, size: verdict.digests.size, at: new Date(stream.now()).toISOString(), ...fromUrl(downloadUrl(entry.identifier, entry.name)) });
      return { kind: "verified", source: verdict.source };
    }
    // Not downloadable (a restricted item with no account) or not the file: the stream below is
    // still offered, and a wrong file is never — the digest that named it stands.
    if (verdict.digests !== undefined) return null;
    streamOnly = true;
  }
  const at = stream.now();
  const record: RemoteRecord = {
    url: downloadUrl(entry.identifier, entry.name),
    size: entry.size,
    identifier: entry.identifier,
    name: entry.name,
    how: "sha1",
    at,
    ...(streamOnly ? { streamOnly: true as const } : {}),
    ...(altMatch(part, matchedSha1) ? { sha1: matchedSha1 } : {}),
  };
  const sources = [remoteRangeSource(part, record)];
  if (!viewer) {
    // A job signs in for an item only signed-in users may download, so the session is held when the
    // play it prepared for asks again (`offerStream` signs only from a held one), insisting through a
    // failed login's wait. No account, or a sign-in that still fails after its retries: not offered,
    // and the tiers below look for another copy.
    if ((await restrictedItems(host.kv)).has(entry.identifier) && (await sessionForSources(host, stream.now, { insist: true })) === null) return null;
    if (!(await rememberRemote(host.kv, part.sha1, record))) return null;
    return { kind: "stream", sources, reason: streamReason(record) };
  }
  const offered = await offerStream(host, part.sha1, sources, { identifier: entry.identifier, url: record.url, now: at, record });
  if ("reason" in offered) return offered.job ? { kind: "pending", platformSlug, reason: offered.reason } : null;
  return { kind: "stream", sources: offered.sources, reason: streamReason(record) };
}

/** What a one-game archive may hold beyond its game: ZIP/7z/RAR headers, a directory, a small text file. */
export const ONE_GAME_SLACK_BYTES = 64 * 1024;

/**
 * Whether an archive is too small to hold anything but this game, so its first file is the game.
 *
 * Then the first member goes before the member by the catalogue's name. The catalogue often names a
 * file differently from the set (a MAME software list's `vertical force (japan).bin` against No-Intro's
 * `Vertical Force (Japan).vb`), and Ether answers a missing named member as the plugin's own wrong
 * answer: measured live, 1.5–4.4 s lost on every cold play, and the fallback that then opened is not
 * saved as the winner (#641), so the next play asks the plugin again and pays it again. A larger
 * archive may hold several games, where the name is the only way to the right one.
 */
export function oneGameArchive(archiveSize: number, partSize: number | null): boolean {
  return partSize !== null && archiveSize <= partSize + ONE_GAME_SLACK_BYTES;
}

/**
 * An archive member as a `container` stream with the catalogue's digests declared (ADR-0032, part C).
 *
 * Only where the caller allows it (`StreamOptions.members`), for a part with a SHA-1 and a size at
 * most {@link STREAM_MEMBER_BYTES}, from a ZIP, 7z or RAR at most that size again for a 7z (a solid
 * one is fetched whole before anything is read, `ExtractMember`). Two sources: the member by the
 * catalogue's name, which is exact when the set names files as the DAT does, and the archive's first
 * file, which is the game in a one-game-per-archive set; the first file goes first when the archive is
 * too small to hold another game ({@link oneGameArchive}). Either is refused by Ether if it is not the
 * catalogued file, so the order costs a failed open at worst.
 */
async function streamMember(
  host: Host,
  indexed: { identifier: string; name: string; url: string; size: number },
  part: Part,
  label: string,
  stream: StreamOptions | undefined,
): Promise<IndexAnswer | null> {
  if (stream === undefined || !stream.members || !part.sha1) return null;
  if (part.size === null || part.size > STREAM_MEMBER_BYTES) return null;
  const format = containerFormat(indexed.name);
  // Ether reads an archive by range only when told its size.
  if (format === null || !(indexed.size > 0)) return null;
  if (format === "7z" && indexed.size > STREAM_MEMBER_BYTES) return null;
  const sha1 = part.sha1.toLowerCase();
  const base = remoteArchiveSource(
    { url: indexed.url, size: indexed.size, label, name: indexed.name },
    { rom: part.rom },
    { id: `stream:${sha1}:first`, mime: romMime(part.rom) },
  );
  const memberLabel =
    `streaming ${part.rom} out of ${label} · Ether checks it against the catalogue's ` +
    "digests and size before serving it";
  const first: PlayableSource = { ...base, ...declaredFor(part, base), label: memberLabel };
  const named: PlayableSource = { ...first, id: `stream:${sha1}:named`, container: { ...base.container!, member: part.rom } };
  const order = oneGameArchive(indexed.size, part.size) ? [first, named] : [named, first];
  const offered = await offerStream(host, sha1, order, { identifier: indexed.identifier, url: indexed.url, now: stream.now() });
  if ("reason" in offered) return null;
  return {
    kind: "stream",
    sources: offered.sources,
    reason:
      `${label}: the member is streamed out of the archive rather than the archive downloaded; Ether checks it ` +
      "against the catalogue's sha1/crc32 and size before serving it and refuses another file",
  };
}

/**
 * A MIME type from a file extension.
 *
 * Worth doing for a `range` source, where Ether hands the URL to a client: a wrong
 * type makes a client refuse the file. `kindstream` sniffs as well, so this only has
 * to be plausible, not authoritative.
 */
export function romMime(name: string): string {
  const dot = name.lastIndexOf(".");
  const extension = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  return ROM_MIME[extension] ?? "application/octet-stream";
}

const ROM_MIME: Record<string, string> = {
  bin: "application/octet-stream",
  iso: "application/x-iso9660-image",
  cue: "application/octet-stream",
  gb: "application/octet-stream",
  gbc: "application/octet-stream",
  gba: "application/octet-stream",
  nes: "application/octet-stream",
  sfc: "application/octet-stream",
  smc: "application/octet-stream",
  n64: "application/octet-stream",
  z64: "application/octet-stream",
  md: "application/octet-stream",
  zip: "application/zip",
  chd: "application/octet-stream",
};
