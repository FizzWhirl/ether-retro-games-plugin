// Files a job proved by archive.org's published digest, remembered so playback can stream them
// (ADR-0032), and the offers playback made, so a stream that failed to open is not offered again.
//
// **Why this exists.** ADR-0006 says a file whose published SHA-1 equals the catalogue's is answered
// as a `range` source with no download. `resolveItem` has that tier, but playback never ran it:
// playback calls `answerFromLocal`, which only knows verified blobs and the set index, and the
// `prepare-item` job ran `resolveItem` and threw its answer away. The job now leaves a record here,
// and the next play answers from it, the way `verified:v2:<sha1>` works for a downloaded blob.
//
// **Why sharded, not one KV key per file.** KV is one budget for everything the plugin remembers —
// 50 MiB and 10,000 keys (`internal/plugins/store.go`) — and `verified:v2:` already spends a key per
// downloaded file. These records are fixed at {@link SHARDS} keys of at most {@link SHARD_ENTRIES}
// entries each (about 20 KiB a key, so ~1.3 MiB in all), oldest dropped first. A lost write (two jobs
// updating one shard at once) is a miss: the file is searched for again, nothing is served wrongly.
//
// **Staleness.** archive.org items change: a file is renamed, an item is darkened or limited to
// signed-in users. A record is trusted for {@link REMOTE_TTL_MS}; after that playback ignores it and
// the job searches again, which is the revalidation. A stream that fails sooner is caught by the
// only signal a plugin gets: Ether keeps a successful resolution for up to 15 minutes
// (`ResolutionCacheMaxTTL`, `pluginitems/store.go`) and calls the plugin again only when it has
// none, so being asked for the same file within {@link OFFER_WINDOW_MS} of offering a stream means
// the open failed (Ether invalidates a cached resolution whose open fails, `kindresolver.go`,
// `openItemByteSourceExcluding`). That stream is then held back for {@link FAILED_HOLD_MS}, and the
// play falls back to the download-and-verify path.

import type { KvService } from "../host.ts";
import { noteFailure } from "./health-log.ts";
import { isGone, isOverLimit, mayPass, nextWait, waitWords, type RetryWait } from "./retry-wait.ts";

/** How a remote file was proved to be the catalogue's. */
export type RemoteProof = "sha1" | "crc32" | "hashed";

/** A file on archive.org proved to be the catalogue's without downloading it. */
export interface RemoteRecord {
  url: string;
  size: number;
  identifier: string;
  /** The file's name inside its item. */
  name: string;
  /** `sha1`/`crc32`: archive.org's published digest matched; `hashed`: Ether hashed the remote file. */
  how: RemoteProof;
  /** When it was proved, in ms. */
  at: number;
  /**
   * The job tried to download it and could not (`fetchedByJob` in `limits.ts`), so playback
   * streams it by range rather than deferring to a job that would fail the same way.
   */
  streamOnly?: true;
  /**
   * The SHA-1 the file matched, when it is another trusted source's for the same file rather than the
   * catalogue's (`Part.alt`): the source then declares this, not the catalogue's digests.
   */
  sha1?: string;
}

interface Entry {
  record?: RemoteRecord;
  /** When playback last offered a stream for this file, and what it pointed at. */
  offeredAt?: number;
  offeredUrl?: string;
  /** When a stream for this file was found to have failed, and its URL. */
  failedAt?: number;
  failedUrl?: string;
  /**
   * Copies not to be fetched for this file now, the newest first, at most {@link PASSED_BY_KEPT}: an
   * archive read in full that holds no copy of it (no member with this SHA-1 and, for a trusted set's
   * archive, no member confidently the game by name either: ADR-0049, ADR-0070), and one that could not
   * be fetched (`tries`). Every write of the entry keeps them ({@link kept}).
   */
  passed?: PassedCopy[];
  /** Last change, for trimming. */
  touched: number;
}

interface PassedCopy {
  url: string;
  /** Until when it is passed by. */
  until: number;
  /** How many fetches of it failed in a row, when that is why (`nextWait`); absent for one read and found wrong. */
  tries?: number;
  /** How many of those fetched it and met an error nobody has listed ({@link noteUnread}). */
  unread?: number;
  why?: string;
}

/** The most copies one file remembers passing by: a game's are the few sets holding it. */
const PASSED_BY_KEPT = 6;

type Shard = Record<string, Entry>;

/** How many KV keys the store may ever use. */
export const SHARDS = 64;

/** The most entries one shard keeps; the least recently touched go first. */
export const SHARD_ENTRIES = 48;

/**
 * How long a record is trusted: a week.
 *
 * The listing it came from is itself trusted for a day (`FILES_TTL_MS`), but a record says more than
 * a listing: the file was found, matched and, once played, opened. archive.org renames or darkens an
 * item rarely, and a stream that stopped working is caught at once by the re-ask rule below, so a
 * week bounds how long a quietly superseded file can be served without costing a job every day.
 */
export const REMOTE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Asked again this soon after offering a stream, the stream failed.
 *
 * Shorter than every lifetime Ether gives a successful resolution: 15 minutes unsigned, and five for
 * a source signed with the account (`SIGNED_SOURCE_TTL_MS`, its `expiresAt`). A re-ask inside four
 * minutes therefore means Ether had no resolution to reuse, which after an offer means its open failed.
 * The one innocent re-ask is a second library item holding the same file played within the window;
 * that costs it the stream once (it is prepared the slow way), never a wrong answer.
 */
export const OFFER_WINDOW_MS = 4 * 60 * 1000;

/** How long a stream that failed is not offered again: long enough to prepare the slow way. */
export const FAILED_HOLD_MS = 6 * 60 * 60 * 1000;

const PREFIX = "remote:v3:";

export function shardKey(index: number): string {
  return `${PREFIX}${index}`;
}

/** The shard a SHA-1 lives in. */
export function shardOfSha1(sha1: string): number {
  const head = Number.parseInt(sha1.slice(0, 4), 16);
  return Number.isFinite(head) ? head % SHARDS : 0;
}

function normal(sha1: string): string {
  return sha1.trim().toLowerCase();
}

async function readShard(kv: KvService, index: number): Promise<Shard> {
  try {
    const raw = await kv.get(shardKey(index));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Shard) : {};
  } catch {
    return {};
  }
}

async function writeShard(kv: KvService, index: number, shard: Shard): Promise<void> {
  const kept = Object.entries(shard)
    .sort((a, b) => (b[1].touched ?? 0) - (a[1].touched ?? 0))
    .slice(0, SHARD_ENTRIES);
  try {
    await kv.put(shardKey(index), JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // A write refused (quota) is a miss next time, never an error for the caller.
  }
}

function validRecord(raw: unknown): RemoteRecord | null {
  const record = raw as Partial<RemoteRecord> | null | undefined;
  if (typeof record?.url !== "string" || typeof record.size !== "number" || typeof record.at !== "number") return null;
  return {
    url: record.url,
    size: record.size,
    identifier: typeof record.identifier === "string" ? record.identifier : "",
    name: typeof record.name === "string" ? record.name : "",
    how: record.how === "crc32" || record.how === "hashed" ? record.how : "sha1",
    at: record.at,
    ...(record.streamOnly === true ? { streamOnly: true as const } : {}),
    ...(typeof record.sha1 === "string" && /^[0-9a-f]{40}$/.test(record.sha1) ? { sha1: record.sha1 } : {}),
  };
}

/** The URL of a stream that failed recently for this file, which a job should not record again. */
export async function failedStreamUrl(kv: KvService, sha1: string, now: number = Date.now()): Promise<string | null> {
  if (!sha1) return null;
  const entry = (await readShard(kv, shardOfSha1(normal(sha1))))[normal(sha1)];
  if (entry?.failedAt === undefined || now - entry.failedAt >= FAILED_HOLD_MS) return null;
  return entry.failedUrl ?? null;
}

/**
 * How long an archive found not to hold a file is not downloaded again for it: a week, as long as a
 * record is trusted. A set republished in that time is rebuilt into the index under a new URL.
 */
export const ABSENT_HOLD_MS = 7 * 24 * 60 * 60 * 1000;

/** What an entry keeps whatever else is written about its file: the copies it passes by. */
function kept(entry: Entry | undefined): Pick<Entry, "passed"> {
  return entry?.passed === undefined ? {} : { passed: entry.passed };
}

async function readEntry(kv: KvService, sha1: string): Promise<Entry | undefined> {
  return sha1 === "" ? undefined : (await readShard(kv, shardOfSha1(normal(sha1))))[normal(sha1)];
}

/** Pass `url` by for this file, first in its list, in place of what was known of it. */
async function passBy(kv: KvService, sha1: string, url: string, now: number, say: (before: PassedCopy | undefined) => Omit<PassedCopy, "url">): Promise<PassedCopy> {
  const key = normal(sha1);
  const index = shardOfSha1(key);
  const shard = await readShard(kv, index);
  const before = shard[key]?.passed ?? [];
  const copy = { url, ...say(before.find((held) => held.url === url)) };
  shard[key] = { ...shard[key], passed: [copy, ...before.filter((held) => held.url !== url)].slice(0, PASSED_BY_KEPT), touched: now };
  await writeShard(kv, index, shard);
  return copy;
}

/**
 * Note that `url` holds no copy of this file ({@link Entry.passed}). Measured live: a 3DS set held
 * another dump of the game, and each retry of the play downloaded the same 48 MB archive again,
 * twenty times in twenty minutes, while nothing else was asked.
 */
export async function noteAbsent(kv: KvService, sha1: string, url: string, now: number = Date.now(), why = "it was read and is not this game"): Promise<void> {
  if (sha1) await passBy(kv, sha1, url, now, () => ({ until: now + ABSENT_HOLD_MS, why }));
}

/** Whether `url` was found not to hold this file within {@link ABSENT_HOLD_MS}. */
export async function knownAbsent(kv: KvService, sha1: string, url: string, now: number = Date.now()): Promise<boolean> {
  const copy = (await readEntry(kv, sha1))?.passed?.find((held) => held.url === url);
  return copy !== undefined && copy.tries === undefined && now < copy.until;
}

/**
 * Note that the copy at `url` could not be fetched for this file (ADR-0119). Gone from its address
 * (`isGone`), or over a limit of the owner's, it is passed by as one found wrong. Any other failure may pass,
 * so it is left alone only for a wait that grows (`nextWait`), and the first not at all. Answers whether it is gone.
 */
export async function noteUnfetched(kv: KvService, sha1: string, url: string, caught: unknown, now: number = Date.now()): Promise<boolean> {
  if (!sha1) return false;
  const words = (caught instanceof Error ? caught.message : String(caught)).replace(/^plugins: /, "").slice(0, 160);
  if (isGone(caught)) {
    await noteAbsent(kv, sha1, url, now, `it is no longer at its address (${words})`);
    return true;
  }
  if (isOverLimit(caught)) {
    await noteAbsent(kv, sha1, url, now, words);
    return true;
  }
  await passBy(kv, sha1, url, now, (before) => ({ ...waitAfter(before, now), why: words }));
  return false;
}

/** The wait after another failure, still knowing how many before it left the archive unread. */
function waitAfter(before: PassedCopy | undefined, now: number): RetryWait & { unread?: number } {
  const wait = nextWait(before?.tries === undefined ? null : { tries: before.tries, until: before.until }, now);
  return wait.tries > 1 && before?.unread !== undefined ? { ...wait, unread: before.unread } : wait;
}

/**
 * How many times an archive may fail to be read for a reason nobody has listed before it is passed
 * by as one that cannot be: each try may download it whole again.
 */
export const UNREAD_TRIES = 3;

/**
 * Note that the archive at `url` was fetched but could not be read for this file (`archiveFailure`). A
 * failure of Ether's that may pass only waits; one that nothing says may pass is a verdict at the
 * {@link UNREAD_TRIES}th, whatever passing failures came between.
 */
export async function noteUnread(kv: KvService, sha1: string, url: string, why: string, now: number = Date.now()): Promise<void> {
  if (!sha1) return;
  await passBy(kv, sha1, url, now, (before) => {
    const wait = waitAfter(before, now);
    const said = { why: why.slice(0, 160) };
    if (mayPass(why)) return { ...wait, ...said };
    const unread = (wait.unread ?? 0) + 1;
    return unread >= UNREAD_TRIES ? { until: now + ABSENT_HOLD_MS, ...said } : { ...wait, unread, ...said };
  });
}

/** How many failed fetches in a row make a game published as a copy be published as its other one ({@link givenUp}). */
export const GIVEN_UP_TRIES = 3;

/** How long after its last wait a copy given up is still not published again. */
const GIVEN_UP_MS = 24 * 60 * 60 * 1000;

/**
 * Whether the copy at `url` should not be **published** as this file's: found wrong, or failing so long that
 * a game with no other way to it is better published as its other copy for a day (a ZIP of CHDs, whose item
 * names them).
 */
export async function givenUp(kv: KvService, sha1: string, url: string, now: number = Date.now()): Promise<boolean> {
  const copy = (await readEntry(kv, sha1))?.passed?.find((held) => held.url === url);
  if (copy === undefined) return false;
  return copy.tries === undefined ? now < copy.until : copy.tries >= GIVEN_UP_TRIES && now < copy.until + GIVEN_UP_MS;
}

/** Forget that the copy at `url` could not be fetched: it was, now. */
export async function forgetUnfetched(kv: KvService, sha1: string, url: string): Promise<void> {
  const key = normal(sha1);
  const index = shardOfSha1(key);
  const shard = await readShard(kv, index);
  const entry = shard[key];
  if (entry?.passed?.some((held) => held.url === url) !== true) return;
  shard[key] = { ...entry, passed: entry.passed.filter((held) => held.url !== url) };
  await writeShard(kv, index, shard);
}

/** Why the copy at `url` is not fetched for this file now, or null: found wrong, gone, or waiting after failed fetches. */
export async function passedBy(kv: KvService, sha1: string, url: string, now: number = Date.now()): Promise<string | null> {
  const copy = (await readEntry(kv, sha1))?.passed?.find((held) => held.url === url);
  if (copy === undefined || now >= copy.until) return null;
  const why = copy.why ?? "it is not this game";
  return copy.tries === undefined ? why : `it failed ${copy.tries} times in a row, the last with ${why}; it is tried again in ${waitWords(copy.until - now)}`;
}

/**
 * Remember a file proved by a published digest or a host hash. A job calls this.
 *
 * Refused (false) when the same URL failed to open within {@link FAILED_HOLD_MS}: recording it again
 * would only hand the next play the stream that just failed.
 */
export async function rememberRemote(kv: KvService, sha1: string, record: RemoteRecord): Promise<boolean> {
  if (!sha1 || record.size <= 0) return false;
  const key = normal(sha1);
  const index = shardOfSha1(key);
  const shard = await readShard(kv, index);
  const entry = shard[key];
  if (entry?.failedAt !== undefined && record.at - entry.failedAt < FAILED_HOLD_MS && entry.failedUrl === record.url) return false;
  shard[key] = { ...kept(entry), record, touched: record.at };
  await writeShard(kv, index, shard);
  return true;
}

/** What playback may do about streaming a file. */
export type StreamGate =
  /** Streaming is allowed; `record` is a fresh one when there is one. */
  | { kind: "open"; record: RemoteRecord | null }
  /** A stream for this file failed recently: answer the slow way. */
  | { kind: "held"; reason: string };

/**
 * Whether playback may offer a stream for this file, and the record to offer when there is one.
 *
 * One KV read, plus one write when it finds that the last offer failed. Call {@link noteOffered}
 * after offering, so the next ask can be told apart from a cached resolution.
 */
export async function streamGate(
  kv: KvService,
  sha1: string,
  now: number,
  /** The game asked for, for the health page's note when the last stream is found to have failed. */
  about: { platform: string; sample: string } = { platform: "", sample: "" },
): Promise<StreamGate> {
  const key = normal(sha1);
  const index = shardOfSha1(key);
  const shard = await readShard(kv, index);
  const entry = shard[key];
  if (entry === undefined) return { kind: "open", record: null };
  if (entry.failedAt !== undefined && now - entry.failedAt < FAILED_HOLD_MS) {
    return { kind: "held", reason: heldReason(entry.failedAt, now) };
  }
  if (entry.offeredAt !== undefined && now - entry.offeredAt < OFFER_WINDOW_MS) {
    const failedUrl = entry.offeredUrl ?? entry.record?.url;
    const failed: Entry = { ...kept(entry), failedAt: now, touched: now, ...(failedUrl === undefined ? {} : { failedUrl }) };
    // The record goes with the failure: whatever it named did not open.
    shard[key] = failed;
    await writeShard(kv, index, shard);
    await noteFailure(kv, { platform: about.platform, source: "archive.org stream", reason: "stream failed to open", sample: about.sample, until: now + FAILED_HOLD_MS }, now);
    return { kind: "held", reason: heldReason(now, now) };
  }
  const record = validRecord(entry.record);
  return { kind: "open", record: record !== null && now - record.at < REMOTE_TTL_MS ? record : null };
}

function heldReason(failedAt: number, now: number): string {
  const hours = Math.max(1, Math.round((FAILED_HOLD_MS - (now - failedAt)) / 3_600_000));
  return (
    "a stream offered for this file a moment ago did not open (Ether asked again instead of reusing it), " +
    `so for the next ${hours} hour${hours === 1 ? "" : "s"} it is downloaded and verified instead`
  );
}

/** Note that playback offered a stream of `url` for this file, keeping (or adding) its record. */
export async function noteOffered(kv: KvService, sha1: string, now: number, url: string, record?: RemoteRecord): Promise<void> {
  const key = normal(sha1);
  const index = shardOfSha1(key);
  const shard = await readShard(kv, index);
  const proved = record ?? validRecord(shard[key]?.record) ?? undefined;
  shard[key] = { ...kept(shard[key]), ...(proved === undefined ? {} : { record: proved }), offeredAt: now, offeredUrl: url, touched: now };
  await writeShard(kv, index, shard);
}
