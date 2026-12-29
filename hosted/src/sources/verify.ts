// Acquire a candidate, verify it, and hand Ether something servable.
//
// The rule this plugin does not bend is "never serve unverified bytes". Before
// Ether v0.3.11 that rule forced every download to pass through the guest, which
// meant serving a 700 MB image cost 700 MB of hashing in a 32 MiB sandbox and the
// bytes were fetched twice. Now it costs one host call:
//
//   1. `http.fetchToCache` downloads into the library blob cache and returns
//      `{blob, size, crc32, md5, sha1}` from a single host-side pass.
//   2. We compare those against the packed index — the same digests the ingest
//      stored, so the comparison is exact rather than approximate.
//   3. On a match we return a playable source that names the **cached blob**, so
//      Ether serves the bytes we already verified with no second download.
//
// Three deliberate refusals, each of which is a way to serve the wrong file:
//
//   * **A digest mismatch is a rejection, not a warning.** The candidate is
//     dropped with the reason, and the caller tries the next one.
//   * **A CRC32 alone is not identity.** It is 32 bits over a set of tens of
//     thousands; it is accepted only when the size is known and agrees.
//   * **No digest means no service.** An expected record with nothing to compare
//     is an unverifiable download, and this module will not produce a source for
//     it. `blobRef` is also the one thing that could serve the wrong bytes if it
//     were ever guessed, so it is only ever the ref the host returned.

import type { FetchCacheResult } from "../host.ts";
import { BlobStore, NotCachedError, UnreadableArchive, type CachedArchive } from "./blob.ts";
import { archiveFailure, damageWords } from "./retry-wait.ts";
import { containerFormat } from "./containers.ts";
import { ONE_HASH_BYTES, acceptedSha1s } from "./declared.ts";
import { crc32 } from "./crc32.ts";
import { sha1Hex } from "./sha1.ts";
import { repairSheet, sheetKind, SHEET_REPAIR_MAX_BYTES } from "./sheet-repair.ts";

/**
 * What Ether reads for a `release` source.
 *
 * Verified at the v0.3.11 tag in `internal/core/kinditem.go` (`ReleaseHint`, line 286)
 * and `internal/plugins/adapters/kindresolver.go` (`openRelease`, line 697). The names
 * are Ether's, not ours, and they are **not** `url`: a magnet in `url` is ignored, the
 * hint then has neither an infohash nor a magnet, and the engine answers
 * `ErrSourceUnavailable`. The failure looks like an unreachable release rather than a
 * malformed one, so the shape is spelled out here instead of assumed.
 *
 * `file` is the selector `release.file` added in v0.3.11 (#479): an exact torrent path
 * or a unique basename, including non-video files. `fileIndex` is the positional
 * fallback. Either one folds into the release id and the debrid cache key.
 */
export interface ReleaseHint {
  magnet?: string;
  infoHash?: string;
  /** Ether's reference to an NZB from `indexer_search` (v0.3.22, `core.ReleaseHint.NZBRef`), fetched through its vault. */
  nzbRef?: string;
  /** Exact torrent path or unique basename. Requires v0.3.11. */
  file?: string;
  /** An archive member inside `file`, by exact path or unique basename (`core.ReleaseHint.FileHint`). */
  fileHint?: string;
  /**
   * The indexer search's own candidate (`core.ReleaseHint.Candidate`), so Ether knows which indexer the
   * release came from (`indexer`/`indexerId`); without it the open failed at `fetch_nzb`, "originating
   * indexer … is no longer configured" (measured 2026-11-24).
   */
  candidate?: {
    title?: string;
    /** A posted file by name (`core.SourceCandidate.File`); Ether selects it when `file` is unset. */
    file?: string;
    nzbRef?: string;
    infoHash?: string;
    magnet?: string;
    torrentRef?: string;
    indexer?: string;
    indexerId?: string;
    size?: number;
    category?: number;
  };
  /** Ether's reference to a torrent file from `indexer_search`, for an indexer that gives no hash or magnet. */
  torrentRef?: string;
  /** Open only from a debrid that already holds the torrent; never wait for it to fetch from peers. */
  cachedOnly?: boolean;
  fileIndex?: number;
  /**
   * How many files the torrent holds, when known. Ether v0.3.18 tries a cached-only add for a torrent
   * of 100+ files even when the debrid's cache check says no, since TorBox's check cannot see the
   * torrents it holds only as a zip (`core.ReleaseHint.FileCount`, #709).
   */
  fileCount?: number;
}

/**
 * What kind of copy a source is, for the plugin's own ordering and choices. **Never sent to Ether**: the
 * resolve route drops it when it writes the reply (`wireSource`, `source-label.ts`), and a source's
 * `id` is not read for it.
 *
 * - `verified`: bytes this plugin proved against the catalogue's checksum (a blob, a checked member);
 * - `stream`: a remote file a published checksum proves, streamed by range or out of its archive;
 * - `trusted`: a trusted set's copy chosen by name (ADR-0049), from archive.org or Minerva;
 * - `listed`: a one-file game's listed archive, whole (ADR-0070); `whole`: a set's own archive (ADR-0059);
 * - `release`: a Minerva release Ether checks by the declared digest; `torrent`, `usenet`: the owner's
 *   indexers' releases (ADR-0044); `extra`: an update or DLC (ADR-0042);
 * - `structure`: a set ZIP's own bytes.
 */
export type SourceOrigin =
  | "verified"
  | "stream"
  | "trusted"
  | "listed"
  | "whole"
  | "release"
  | "torrent"
  | "usenet"
  | "plugin"
  | "extra"
  | "structure";

/** A playable source as Ether's kind contract accepts it. */
export interface PlayableSource {
  id: string;
  /** What kind of copy this is ({@link SourceOrigin}); the plugin's own, dropped before Ether sees it. */
  origin: SourceOrigin;
  /** Where a kept copy was downloaded from (`placeOf`), for its name in History; dropped with `origin`. */
  from?: string;
  /**
   * Interchangeable sources share a tier (ether#734, #736, v0.3.19): Ether reorders within it by
   * measured speed and lets one overtake another that stalls. Absent, Ether keeps the given order.
   */
  tier?: number;
  pattern: "download" | "range" | "direct" | "container" | "release" | "file";
  /**
   * A `range` source only: how many connections Ether may read it over, 1 to 6 (ether#896,
   * `kindstream.go`). Written only in `intake/resolve.ts` (`RANGE_CONNECTIONS`).
   */
  connections?: number;
  mime: string;
  size?: number;
  url?: string;
  /**
   * Request headers Ether sets on every fetch of `url` (`PlayableSource.Headers`, expanded by
   * `kindstream.ExpandHeaders`). Written only by `signSource` (`sources/archive-account.ts`): the
   * Internet Archive account's keys and cookies, on archive.org URLs only.
   */
  headers?: Record<string, string>;
  /**
   * Unix seconds after which Ether drops this source from its caches instead of opening it
   * (`PlayableSource.ExpiresAt`). Set on every signed source, so a session is not replayed for long.
   */
  expiresAt?: number;
  /** `blob:<sha256>`, content-addressed, in this plugin's own library namespace. */
  blobRef?: string;
  /**
   * Every accepted dump's digests (lower-case hex, at most `MAX_DIGESTS` a kind), declared so Ether can refuse a
   * wrong file and accept a copy of any good dump (ether#642, ether#1331). Written only by
   * `sources/declared.ts`.
   */
  sha1s?: string[];
  crc32s?: string[];
  /**
   * Ether's download limit for this source. A digest-declared source no larger is read whole and
   * checked before a byte is served; a larger one streams and is checked as it passes
   * (`kindstream.applyDigests`, v0.3.18 `140d366`). Unset, Ether uses the smaller of the plugin's
   * download grant and the library's limit (`effectiveDownloadMaxBytes`).
   */
  maxBytes?: number;
  label?: string;
  /** Required when `pattern` is `release`; `url` is not read for that pattern. */
  release?: ReleaseHint;
  /** Required when `pattern` is `container`; a bare `url` names no volume or member. */
  container?: {
    /** `""` sniffs. Ether accepts only zip/cbz/epub, 7z/cb7, rar/cbr/rar4/rar5. */
    format?: string;
    /** `headers` as on the source: Ether reads a volume's own (`VolumeRef.Headers`), not the source's. */
    volumes: Array<{ url?: string; blobRef?: string; size: number; headers?: Record<string, string> }>;
    member?: string;
    memberIndex?: number;
  };
}

/** A host error that means the archive's compression cannot be decoded at all, not that a read failed. */
const UNDECODABLE = /unsupported [0-9a-z]+ coder|not sequentially decodable|compression method cannot|unsupported compression|unsupported method/i;

/** What the catalogue says this file should be. */
export interface Expected {
  /** The record's SHA-1, or "" when the DAT published none. */
  sha1: string;
  crc32: string;
  size: number | null;
  /**
   * Other trusted sources' SHA-1s for the same file (`StoredPart.altSha1`): Redump and No-Intro list
   * some discs with other checksums, both good dumps, so a copy matching any of them verifies.
   */
  alt?: readonly string[];
}

/** A download that passed verification, with the digests proving it. */
export interface Verified {
  ok: true;
  source: PlayableSource;
  digests: FetchCacheResult;
}

/** A download that did not, with a reason the owner can act on. */
export interface Rejected {
  ok: false;
  reason: string;
  /** Present when the download itself succeeded and only the comparison failed. */
  digests?: FetchCacheResult;
  /**
   * The check was not made — no time left for its next step, or a download it was told not to
   * start — so it says nothing about the bytes. A caller with a job to hand it to defers.
   */
  deferred?: true;
  /** The archive cannot give the file: every member was read and none is it, or it is damaged or over the owner's limits. */
  absent?: true;
  /** The archive was fetched, and reading it failed for a reason that is not known to be about its bytes. */
  unread?: true;
  /**
   * The archive read, when `absent`: its blob and members, so a trusted set's copy can be chosen from
   * it by name without downloading it again (`sources/trusted.ts`, ADR-0049).
   */
  archive?: { blob: string; size: number; members: ReadonlyArray<{ name: string; size: number; index: number }> };
}

export type Verdict = Verified | Rejected;

/**
 * Does the downloaded file match the catalogue record?
 *
 * Split out because it is the whole decision and it deserves to be testable
 * without a host: SHA-1 first, then CRC32 corroborated by size.
 */
export function matches(expected: Expected, actual: { sha1: string; crc32: string; size: number }): boolean {
  const sha1s = acceptedSha1s(expected);
  if (sha1s.length > 0) return sha1s.includes(actual.sha1.toLowerCase());

  const crc32 = expected.crc32.trim().toLowerCase();
  if (!crc32) return false; // nothing to compare: not a match, not a pass
  if (actual.crc32.toLowerCase() !== crc32) return false;
  // A CRC32 collision is cheap to construct and cheap to hit by accident across a
  // 15k-record platform, so the size has to agree as well.
  return expected.size !== null && expected.size === actual.size;
}

/** Why a record with no usable digest can never be verified. */
export function unverifiable(expected: Expected): string | null {
  if (expected.sha1.trim() !== "") return null;
  if (expected.crc32.trim() === "") return "the catalogue record carries no digest to verify against";
  if (expected.size === null) return "the catalogue record has a CRC32 but no size to corroborate it";
  return null;
}

/**
 * Download a candidate into the cache and verify it against the catalogue.
 *
 * Returns the rejection rather than throwing: a bad candidate is an ordinary
 * outcome of searching, and the caller's job is to try the next one.
 */
export async function acquire(
  blobs: BlobStore,
  expected: Expected,
  url: string,
  options: { name: string; mime?: string; label?: string; id?: string },
): Promise<Verdict> {
  const reason = unverifiable(expected);
  if (reason) return { ok: false, reason };

  let digests: FetchCacheResult;
  try {
    digests = await blobs.fetch(url, options.name);
  } catch (caught) {
    return { ok: false, reason: caught instanceof Error ? caught.message : String(caught) };
  }

  if (!matches(expected, digests)) {
    const wanted = expected.sha1 ? `sha1 ${expected.sha1}` : `crc32 ${expected.crc32} (${expected.size} bytes)`;
    const got = `sha1 ${digests.sha1}, crc32 ${digests.crc32}, ${digests.size} bytes`;
    return { ok: false, reason: `the download is not the catalogued file: expected ${wanted}; got ${got}`, digests };
  }

  return {
    ok: true,
    digests,
    source: {
      id: options.id ?? `verified:${digests.sha1}`,
      origin: "verified",
      pattern: "download",
      mime: options.mime ?? "application/octet-stream",
      size: digests.size,
      blobRef: digests.blob,
      // The label is what an owner sees in the item drawer when a client asks why
      // this source was chosen, so it names the evidence rather than the pattern.
      label: options.label ?? `verified by sha1 ${digests.sha1.slice(0, 12)}`,
    },
  };
}

/**
 * A catalogued file taken alone out of the remote ZIP at `zipUrl` by the host and checked by its
 * digests (ether#1618, `http.fetchToCache` with `member`): only that member's bytes are downloaded,
 * on six connections, rather than the whole ZIP. `member` is the exact stored name. A job's work: Ether
 * refuses a member download anywhere else. A copy that does not match is deleted.
 */
export async function verifyZipMember(
  blobs: BlobStore,
  expected: Expected,
  zipUrl: string,
  member: string,
  options: { name: string; mime?: string; label?: string },
): Promise<MemberVerdict> {
  const reason = unverifiable(expected);
  if (reason) return { ok: false, reason };
  let digests: FetchCacheResult;
  try {
    digests = await blobs.fetch(zipUrl, options.name, { member });
  } catch (caught) {
    return { ok: false, reason: `${member} alone out of its ZIP: ${caught instanceof Error ? caught.message : String(caught)}` };
  }
  if (!matches(expected, digests)) {
    await blobs.discard([digests.blob], "a ZIP member that did not match");
    const wanted = acceptedSha1s(expected).length > 0 ? `sha1 ${acceptedSha1s(expected).join(" or ")}` : `crc32 ${expected.crc32} (${expected.size} bytes)`;
    return { ok: false, reason: `${member} is not the catalogued file: expected ${wanted}; got sha1 ${digests.sha1}, crc32 ${digests.crc32}, ${digests.size} bytes`, digests };
  }
  return {
    ok: true,
    member,
    memberIndex: -1,
    size: digests.size,
    crc32: digests.crc32,
    blob: digests.blob,
    source: memberBlobSource(digests.blob, member, digests.size, { ...options, label: options.label ?? `${member} taken alone out of ${options.name}, verified` }),
  };
}

/** A member of an archive that turned out to be the catalogued file. */
export interface VerifiedMember {
  ok: true;
  /** The member's path inside the archive. */
  member: string;
  memberIndex: number;
  size: number;
  crc32: string;
  /** The archive, now a cached blob, so nothing downloads twice. */
  blob: string;
  source: PlayableSource;
}

/**
 * The answer to "is this remote file the catalogued one?", from the host's own hash.
 *
 * `unavailable` distinguishes "the host could not answer" from "the answer is no",
 * because the ladder must fall through to a download in the first case and refuse in the second.
 */
export type RemoteDigest =
  | { kind: "match"; size: number; digest: string }
  | { kind: "mismatch"; reason: string }
  | { kind: "unavailable" };

/**
 * Verify a remote file **without downloading it into the guest**.
 *
 * `http.hash` (ether#534) has the host stream the URL itself and return the digests, so a large
 * file costs one host-side read instead of a guest download that cannot fit a five-second viewer
 * call. Up to {@link ONE_HASH_BYTES}: Ether stops a hash after ten minutes (ADR-0033), so a 4 GB
 * disc image does not finish there. This is the tier that makes verification coverage a property of the
 * provider rather than of the deadline.
 *
 * Three outcomes, and the caller must distinguish all of them:
 *
 * - **A digest that matches** — verified, serve it.
 * - **A digest that differs** — the file is *known wrong* and is never served.
 * - **Unavailable** — the host refused the hash, or the digest is still being computed. Fall
 *   through to the download path as though this tier did not exist.
 */
export async function hashRemote(
  host: BlobStore["host"],
  url: string,
  expected: { sha1: string; crc32: string; size: number | null; alt?: readonly string[] },
  /** The account's headers for an item only signed-in users may download (ether#660). */
  headers?: Record<string, string>,
): Promise<RemoteDigest> {

  // Only SHA-1 is accepted here. The catalogue publishes SHA-1 and CRC32; the host offers
  // SHA-256/SHA-1/MD5 and no CRC32, so a record with only a CRC32 cannot use this tier at all.
  // Comparing a CRC32 to anything the host returns would be a fabricated match.
  const accepted = acceptedSha1s(expected);
  if (accepted.length === 0) return { kind: "unavailable" };
  // **Not a file one hash cannot finish.** Ether bounds `http.hash` at ten minutes
  // (ADR-0033), so a file over `ONE_HASH_BYTES` is read for ten minutes and thrown away, every
  // time it is asked for. Unavailable lets the ladder fall through at once.
  if (expected.size !== null && expected.size > ONE_HASH_BYTES) return { kind: "unavailable" };

  let answer;
  try {
    answer = await host.http.hash({
      url,
      algo: "sha1",
      ...(expected.size === null ? {} : { expectSize: expected.size }),
      ...(headers !== undefined && Object.keys(headers).length > 0 ? { headers } : {}),
    });
  } catch (caught) {
    // A refusal (a host outside the plugin's allowed list, a size outside the host's cap) is a
    // tier that cannot run, not a file that is wrong.
    return { kind: "unavailable" };
  }
  if (answer === undefined || answer.pending || !answer.sha1) return { kind: "unavailable" };
  if (expected.size !== null && answer.size !== expected.size) {
    return { kind: "mismatch", reason: `the remote file is ${answer.size} bytes, not ${expected.size}` };
  }
  const got = answer.sha1.trim().toLowerCase();
  // `digest` below is the one matched, which a source then declares: an alternate's, if so.
  if (!accepted.includes(got)) {
    return {
      kind: "mismatch",
      reason: `the remote file's sha1 is ${got.slice(0, 12)}…, not the catalogued one`,
    };
  }
  return { kind: "match", size: answer.size, digest: got };
}

export type MemberVerdict = VerifiedMember | Rejected;

/** The member whose name is the wanted file's (by basename, ignoring case) first; the rest in order. */
function namedFirst<T extends { name: string }>(members: readonly T[], wanted: string | undefined): T[] {
  if (wanted === undefined || wanted === "") return [...members];
  const base = (name: string) => name.slice(name.lastIndexOf("/") + 1).toLowerCase();
  const target = base(wanted);
  const named = members.filter((member) => base(member.name) === target);
  return named.length === 0 ? [...members] : [...named, ...members.filter((member) => base(member.name) !== target)];
}

/**
 * Find a catalogued file **inside** a provider's archive and verify it.
 *
 * This exists because the biggest archive.org collection of ROMs ships one game per
 * `.zip`, and an archive's member digests are not published — `/metadata` lists the archive
 * and its own digest, not what is inside it. So a wrapped file cannot be verified the
 * cheap way, and the search that excludes wrappers throws those items away.
 *
 * Measured: per-game archives are small — median 11 KiB in one No-Intro set and
 * 324 KiB in another, 100% under the inline limit — so downloading one to look inside
 * fits a viewer request.
 *
 * **ZIP, 7z and RAR are all readable here**, since Ether v0.3.12 added 7z and RAR to the
 * plugin archive service (#502): `internal/plugins/host_archive.go` detects the format by
 * signature and its `archive.open`/`archive.extract` both work for all three. That matters
 * for coverage rather than tidiness — measured on the r-Roms sets, 4,037 files (7%) were 7z
 * or RAR, and on the Game Boy index 1,892 of 1,903 archives are `.7z`, so treating only ZIP
 * as openable left that platform with **no** verifiable source at all.
 *
 * What is *not* universal is streaming a compressed member to a client from the archive
 * itself: `internal/kindstream/container.go`'s `ExtractMember` still requires ZIP, so a
 * remote 7z/RAR is only streamable when its member is stored uncompressed. That is why a
 * verified member is served as **its own blob** below rather than as a container volume.
 *
 * The match is on **CRC32 plus size across every member**, not on the member's name. A
 * MAME softlist calls a file `sns-y5-0.u1` and the archive calls it
 * `Claymates (USA).sfc`; names do not agree, so the digest has to decide. Where a record
 * publishes a SHA-1 with no CRC32, the host's `archive.extract` hashes the member instead
 * (ether#548) — that is the path which made SHA-1-only disc records servable.
 */
export async function verifyInArchive(
  blobs: BlobStore,
  expected: Expected,
  url: string,
  options: {
    name: string;
    mime?: string;
    label?: string;
    deadlineAt?: number;
    member?: string;
    /**
     * What one host call (reopening the archive, extracting a member) is assumed to cost. A step
     * starts only while this much is left before `deadlineAt`: the deadline is checked *between*
     * host calls, so a call started with a millisecond left runs past it. 0 (the default) keeps
     * the job behaviour, where the deadline is hours away.
     */
    stepMs?: number;
    /** Check only a copy already in the cache; never download (a playback call). */
    cachedOnly?: boolean;
    /**
     * The catalogue's names for the item's other parts. Given for a `.cue`/`.gdi`, a sheet in the
     * archive that names renamed tracks is rewritten to these names and accepted only if it then
     * has the catalogue's digest (`repairedSheet`).
     */
    siblings?: readonly string[];
    /** How to get the archive when `url` cannot simply be downloaded: a member read by range (`ranged-zip.ts`). */
    fetch?: () => Promise<{ blob: string; size: number }>;
    /** The archive was already fetched once more by this check, after its copy was gone from the cache. */
    refetched?: boolean;
  },
): Promise<MemberVerdict> {
  const stepMs = options.stepMs ?? 0;
  /** Whether the next host call can still finish before the deadline. */
  const outOfTime = (): boolean => options.deadlineAt !== undefined && Date.now() + stepMs >= options.deadlineAt;
  // **Members are checked through `archive.extract`** (ether#548): the host extracts one into the
  // cache and hashes it while it writes, so a SHA-1-only record — a disc-platform DAT publishes
  // SHA-1 and often no CRC32 at all — is servable from an archive, and nothing is read into the
  // guest. Reading members into the guest and CRCing them in JavaScript measured about 90 s a file
  // on a Neo Geo set whose nine 512 KiB chips share one size. A CRC-32 is identity only beside a
  // size.
  if (expected.sha1.trim() === "" && (expected.crc32.trim() === "" || expected.size === null)) {
    return { ok: false, reason: "this record has no CRC32 and size, so a member extracted from an archive cannot be verified" };
  }

  // **A download is the most expensive thing this route does**, and the tier ladder may reach
  // it for several candidates before the last one matches. Measured live: 36 s spent mostly on
  // wrapper downloads that could not match, against a five-second viewer deadline. Refusing
  // here is a different answer from "the file is wrong", and the reason says so.
  if (outOfTime()) {
    return {
      ok: false,
      deferred: true,
      reason:
        "skipped: this call has no time left to download the archive and check a member inside it",
    };
  }

  let archive;
  try {
    archive = await blobs.archiveForChecking(url, options.name, Date.now, { cachedOnly: options.cachedOnly === true, mayBeGone: true, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) });
  } catch (caught) {
    if (caught instanceof NotCachedError) return { ok: false, deferred: true, reason: `skipped: ${caught.message}` };
    const reason = caught instanceof Error ? caught.message : String(caught);
    // A failed fetch says nothing about the archive. One whose list of files cannot be read may be a server's
    // error page answered as the file, so it is read again a few times (`noteUnread`) before it is a verdict.
    if (!(caught instanceof UnreadableArchive)) return { ok: false, reason };
    const failure = archiveFailure(caught);
    if (failure === "limit") return { ok: false, absent: true, reason };
    return { ok: false, unread: true, reason: failure === "damaged" ? damageWords(reason) : reason };
  }

  const wanted = expected.crc32.trim().toLowerCase();
  const wantedSha1 = expected.sha1.trim().toLowerCase();
  const accepted = acceptedSha1s(expected);
  const rejections: string[] = [];
  let undecodable = 0;
  let damaged = 0;
  let unread = 0;
  let tried = 0;
  const members = namedFirst(archive.members, options.member);

  // One host call per member that passes the size filter, and the host does the hashing while it
  // streams. Nothing is buffered in guest memory, which is the point: a disc-image member is far
  // larger than the guest's heap. The member named like the file goes first, so a set whose files
  // share a size is usually one call, not one per file of that size.
  for (const member of members) {
    if (expected.size !== null && member.size !== expected.size) continue;
    if (outOfTime()) {
      return { ok: false, deferred: true, reason: "skipped: this call has no time left to finish checking members" };
    }
    tried += 1;
    let extracted;
    try {
      extracted = await blobs.extract(archive.blob, member);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      // **The copy went from the cache since it was listed** (evicted, or listed by an earlier call):
      // fetched once more, by a job. A playback call says only that a job must look.
      if (/blob not found/.test(message)) {
        if (options.refetched !== true) await blobs.forgetArchive(url);
        if (options.cachedOnly === true) return { ok: false, deferred: true, reason: `skipped: ${options.name} is no longer in the cache` };
        if (options.refetched !== true) return await verifyInArchive(blobs, expected, url, { ...options, refetched: true });
      }
      const failure = UNDECODABLE.test(message) ? "undecodable" : archiveFailure(caught);
      if (failure === "undecodable") undecodable += 1;
      else if (failure === "damaged") damaged += 1;
      else if (failure !== "limit") unread += 1;
      // Said another way than a download that broke off, which may pass (`mayPass`).
      rejections.push(`${member.name}: ${failure === "damaged" ? damageWords(message) : message}`);
      continue;
    }
    // SHA-1 when the record has one; a CRC-32 record is matched on CRC-32, beside the size above.
    if (accepted.length > 0 ? !accepted.includes(extracted.sha1.toLowerCase()) : extracted.crc32.toLowerCase().padStart(8, "0") !== wanted.padStart(8, "0")) {
      // **A member that did not match is a temporary too**: the extract wrote it into the library
      // namespace, a disc track of hundreds of MB. Deleted (ADR-0030),
      // unless a record keeps the same bytes: another game's verified file, say.
      await blobs.discard([extracted.ref], "a member that did not match");
      rejections.push(
        accepted.length > 0
          ? `${member.name}: sha1 ${extracted.sha1} is not ${accepted.join(" or ")}`
          : `${member.name}: crc32 ${extracted.crc32} is not ${wanted}`,
      );
      continue;
    }
    return {
      ok: true,
      member: member.name,
      memberIndex: member.index,
      size: extracted.size,
      crc32: extracted.crc32,
      // **The member's own blob, not the archive's.** `archive.extract` writes the member into
      // the cache and answers `ref: blob:<sha256>`, so this is the file. Recording
      // `archive.blob` here instead — with the member's size beside it — is what made every
      // archive-verified item unplayable: the remembered verdict was replayed as a `download`
      // source naming the ZIP and declaring the member's length, and Ether refused it with
      // `kindstream: blobRef size 11422 != declared 34128`. Measured on a live install: the
      // resolve succeeded, the blob existed, and the client got a 503.
      blob: extracted.ref,
      source: memberBlobSource(extracted.ref, member.name, extracted.size, options),
    };
  }
  const repaired = await repairedSheet(blobs, archive, expected, options, outOfTime);
  if (repaired !== null) return repaired;
  // **An archive the host cannot decode holds nothing this plugin can serve.** Every member of the
  // catalogue's size failed with a compression Ether does not implement (7z with Zstandard, coder
  // `04f71101`): as a stream Ether refuses it too, so treated as merely unchecked it was offered,
  // refused, and prepared again on every play (measured live, Lynx `Pong-4-Fun`, 2026-11-25).
  if (tried > 0 && undecodable === tried) {
    return {
      ok: false,
      absent: true,
      reason: `${options.label ?? options.name} uses a compression Ether cannot decode, so its copy cannot be served: ${rejections[0] ?? ""}`.slice(0, 400),
    };
  }
  // **A member that could not be read was not compared** (a locked database, a full cache, a copy evicted
  // under the read), so the archive is not said to lack the file: that verdict is kept for a week. Damaged
  // data and a member over the owner's limits are not that: they fail the same way every time.
  if (unread > 0) {
    return { ok: false, unread: true, reason: `${unread} file${unread === 1 ? "" : "s"} in it could not be read, so it was not checked: ${rejections.slice(0, 3).join("; ")}`.slice(0, 400) };
  }
  // A damaged archive is not offered whole either, so its members are not handed on.
  if (damaged > 0) {
    return { ok: false, absent: true, reason: `${options.label ?? options.name} is damaged, so the file cannot be taken out of it: ${rejections.slice(0, 3).join("; ")}`.slice(0, 400) };
  }
  if (wantedSha1 === "") return { ...crcMiss(options.name, expected.size, rejections), archive: archiveFacts(archive) };
  return {
    ok: false,
    absent: true,
    archive: archiveFacts(archive),
    reason: `no member of ${options.label ?? options.name} matches sha1 ${accepted.join(" or ")}${rejections.length > 0 ? `: ${rejections.slice(0, 3).join("; ")}` : ""}`,
  };
}

/**
 * A track sheet whose `FILE` names a collection changed, put back to the catalogue's bytes.
 *
 * Measured live: `rr-example-playstation-u` replaced `&` in its file names (no name in its 1,659 files
 * holds one; Redump's `… Rage! & Crash …` is there as `… Rage!   Crash …`), so the `.cue` inside
 * names renamed tracks and matches no Redump SHA-1, while the tracks themselves verify. The sheet is
 * rewritten to the DAT's track names (`sheet-repair.ts`) and kept **only** when the result's size
 * and digest are the catalogue's, so this never serves an unverified byte: the repaired bytes are
 * written as a blob of their own, as a guest-read member is.
 */
async function repairedSheet(
  blobs: BlobStore,
  archive: CachedArchive,
  expected: Expected,
  options: { name: string; mime?: string; label?: string; member?: string; siblings?: readonly string[] },
  outOfTime: () => boolean,
): Promise<VerifiedMember | null> {
  const wanted = options.member ?? "";
  const kind = sheetKind(wanted);
  const siblings = options.siblings ?? [];
  if (kind === null || siblings.length === 0) return null;
  const accepted = acceptedSha1s(expected);
  const wantedCrc = expected.crc32.trim().toLowerCase();
  // Identity is the SHA-1, or a CRC-32 beside a size, exactly as for a member read whole.
  if (accepted.length === 0 && (wantedCrc === "" || expected.size === null)) return null;
  for (const member of namedFirst(archive.members.filter((each) => sheetKind(each.name) === kind), wanted)) {
    if (member.size > SHEET_REPAIR_MAX_BYTES) continue;
    if (outOfTime()) return null;
    let bytes: Uint8Array;
    try {
      bytes = await archive.bytes(member);
    } catch {
      continue;
    }
    for (const candidate of repairSheet(member.name, bytes, siblings)) {
      if (expected.size !== null && candidate.length !== expected.size) continue;
      const digest = crc32(candidate);
      if (accepted.length > 0 ? !accepted.includes(sha1Hex(candidate)) : digest.padStart(8, "0") !== wantedCrc.padStart(8, "0")) continue;
      const repairedName = wanted.slice(wanted.lastIndexOf("/") + 1);
      const blob = await blobs.put(repairedName, candidate);
      return {
        ok: true,
        member: member.name,
        memberIndex: member.index,
        size: candidate.length,
        crc32: digest,
        blob,
        source: memberBlobSource(blob, repairedName, candidate.length, {
          ...options,
          label: `${options.label ?? options.name}: ${member.name}, track names restored to the catalogue's and verified`,
        }),
      };
    }
  }
  return null;
}

/** What a trusted-set choice needs of an archive: its blob and the members' names and sizes. */
function archiveFacts(archive: CachedArchive): NonNullable<Rejected["archive"]> {
  return { blob: archive.blob, size: archive.size, members: archive.members.map((member) => ({ name: member.name, size: member.size, index: member.index })) };
}

/** Why no member matched a CRC-32 record: one wording for the host and guest paths. */
function crcMiss(name: string, size: number | null, rejections: readonly string[]): Rejected {
  return {
    ok: false,
    absent: true,
    reason:
      rejections.length > 0
        ? `nothing inside ${name} matched: ${rejections.slice(0, 3).join("; ")}`
        : `${name} holds no member of ${size} bytes, so nothing could be the catalogued file`,
  };
}

/**
 * A `container` source naming the **remote** archive, for a file too large to download here.
 *
 * The difference from {@link memberBlobSource} is one field and the whole cold-start story. That
 * one hands over a `blobRef` because the member is already in the cache; this one hands over a `url`,
 * and Ether then opens the archive itself over HTTP ranges — `internal/kindstream/container.go`,
 * `openVolumeRef` builds an `httpReaderAt` for a `url` volume, and `selectArchiveMember` matches the
 * member by path and then by a **unique basename**. So a 4 GB disc image costs a resolve call one
 * index lookup and no download at all, and the bytes never pass through this plugin.
 *
 * **Nothing here is hashed.** That is the price: the bytes are chosen by a name matched to the
 * catalogue, so the member may be a different dump of the same game. The label says so and the
 * caller adds a reason, because a person listening to a boot ROM cannot tell.
 */
export function remoteArchiveSource(
  archive: { url: string; size: number; label: string; name: string },
  wanted: { rom: string; name?: string },
  options: { id: string; mime: string },
): PlayableSource {
  return {
    id: options.id,
    origin: "stream",
    pattern: "container",
    // Supplied by the caller: `romMime` lives in `intake/resolve.ts`, which imports this module, so
    // reading it here would be a cycle for one switch statement.
    mime: options.mime,
    container: {
      // **The real format, not `"zip"`.** Ether detects the format by signature and refuses on a
      // mismatch (`kindstream/container.go`, `resolveFormat`), so guessing ZIP for a `.7z` would
      // turn a streamable member into a hard error. It also decides whether the member can be read
      // at all: a compressed member of a non-ZIP container cannot be decoded for a client, while a
      // ZIP, or a stored member of any format, streams by range.
      format: containerFormat(archive.name) ?? "",
      // `size` is the archive's own length, which Ether uses as the known size of the volume.
      volumes: [{ url: archive.url, size: archive.size }],
      // **No `member` hint, deliberately.** The catalogue names a file by its DAT entry
      // (`combat - tank-plus (tank) (1977) … .bin`) and the archive names it by its set's
      // convention (`Combat ~ Tank-Plus (USA).bin`), so the two never agree — measured, Ether
      // answered `container: archive member "…" not found` for an archive that held the game.
      //
      // Omitting it makes `selectArchiveMember` take `nonDir[0]` (`kindstream/container.go`),
      // which is exactly right for a set that ships one game per archive — the shape every
      // No-Intro-style collection uses, and the only shape the index lists per game.
      //
      // The member is therefore chosen by position rather than by name. That is consistent with
      // this tier's label: the bytes were already matched by name, not hashed, and the caller
      // says so.
    },
    label:
      `streaming ${wanted.rom} from ${archive.label} · ` +
      "read from the archive by range; the member was matched by name and was not hashed",
  };
}

/**
 * A verified member, served as **its own cached blob**.
 *
 * Not a `container` volume, deliberately. Streaming a member out of an archive only works when
 * Ether can decode that archive for a client, and `internal/kindstream/container.go`'s
 * `ExtractMember` still refuses anything but ZIP — so a 7z or RAR archive would publish as a
 * container that fails at play time. A blob has no such restriction: it is already the file, so
 * every format serves the same way.
 *
 * That distinction is the reason 7z/RAR support had to be finished properly rather than by
 * deleting a guard. `archive.open` and `archive.extract` read all three formats (Ether v0.3.12,
 * #502), but the client-facing container path does not, so verification (which is ours) and
 * serving (which is Ether's) are two different capabilities.
 */
function memberBlobSource(
  blobRef: string,
  memberName: string,
  size: number,
  options: { name: string; mime?: string; label?: string },
): PlayableSource {
  return {
    id: `verified:${blobRef.slice(-16)}:${memberName}`,
    origin: "verified",
    pattern: "download",
    mime: options.mime ?? "application/octet-stream",
    size,
    blobRef,
    label: options.label ?? `${memberName} in ${options.name}`,
  };
}
