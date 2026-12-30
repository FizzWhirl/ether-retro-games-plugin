// Getting bytes out of the host, not through the guest.
//
//   * `http.fetchToCache` streams a URL into the library blob cache and returns
//     `{blob, size, crc32, md5, sha1, status}` from one host-side pass, so a
//     700 MB download costs the guest no memory and no hashing.
//   * `cache.read` returns at most `readBytes` of a cached blob.
//   * `archive.list` / `archive.open` / `archive.read` read a ZIP's directory and
//     members' bytes by range, so a 34 MiB dump is never reassembled.
//
// The guest still has to *parse* what it reads, which is why text arrives in
// chunks decoded across boundaries rather than as one string: a DAT is a few
// megabytes, and holding it twice is a needless way to find the heap limit.

import type { ArchiveExtractResult, ArchiveMember, ArchiveReadResult, FetchCacheResult, Host } from "../host.ts";
import { RewordedError, archiveFailure } from "./retry-wait.ts";
import { ARCHIVE_SIZE_REFUSAL, explainArchiveRefusal, explainArchiveSizeRefusal, ownerLimits } from "../limits.ts";
import { LIBRARY_KEY, TEMPORARY_KEY } from "../library.ts";
import { withArchiveAccount } from "./archive-account.ts";
import { discardTemporaries, noteKept } from "./discard.ts";
import { base64Encode, toBytes, utf8Length, Utf8Decoder } from "./bytes.ts";
import { FETCH_TIMEOUT_MS } from "./declared.ts";
// @marketplace import { copyRequest } from "../editions/stock-record.ts";


/** The most reads `archive.read` accepts in one call. */
export const MAX_BATCH_READS = 4096;

/**
 * The per-call read ceiling this host will accept, in bytes: `runtime.limits().readBytes`,
 * `clamp(memoryBytes / 4, 8 MiB, 512 MiB)`, so 96 MiB on our 384 MiB grant.
 *
 * Asked once per host and kept, because it cannot change during a call and every reader needs it.
 */
const readCeilings = new WeakMap<object, number>();

export async function readCeiling(host: Host): Promise<number> {
  const held = readCeilings.get(host);
  if (held !== undefined) return held;
  const reported = (await host.runtime.limits()).readBytes;
  if (typeof reported !== "number" || !Number.isFinite(reported) || reported <= 0) {
    throw new Error(`runtime.limits() reported no read ceiling (readBytes: ${JSON.stringify(reported)})`);
  }
  readCeilings.set(host, reported);
  return reported;
}

/** A batch read's bytes: through the binary crossing they arrive as bytes, else as base64. */
export function readResultBytes(result: ArchiveReadResult): Uint8Array {
  return result.bytes ?? toBytes(result);
}


/** A downloaded file, digestible and readable as text. */
export interface CachedFile {
  /** `blob:<sha256>` of the stored bytes. */
  blob: string;
  size: number;
  crc32: string;
  md5: string;
  sha1: string;
  /** The file's text, in chunks, decoded across boundaries. */
  text(): AsyncGenerator<string>;
}

/**
 * A blob ref as a plain string, whatever envelope the host used.
 *
 * **A hosted host returns `{blob: "<ref>"}` from `cache.put`**, because every guest call answers
 * a JSON object and nothing unwraps a single-key result. Taking that at face value is not
 * harmless: measured on a live install, a LaunchBox platform record stored
 * `{"blob":{"blob":"blob:e3b0…"}}` and every read afterwards was handed an object — and a caller
 * that string-tests the ref (as the dump pile does) throws `not a function` deep inside a read.
 *
 * Throws rather than coercing an unrecognisable value, because a ref that is not a string is a
 * bug worth seeing at the call, not a thing to paper over with `String()`.
 */
export function normaliseRef(value: unknown): string {
  if (typeof value === "string" && value !== "") return value;
  if (value !== null && typeof value === "object") {
    const shaped = value as { blob?: unknown; ref?: unknown };
    if (typeof shaped.blob === "string" && shaped.blob !== "") return shaped.blob;
    if (typeof shaped.ref === "string" && shaped.ref !== "") return shaped.ref;
  }
  throw new Error(
    `the host returned ${JSON.stringify(value)} as a blob ref, which is not a string; ` +
      "cache.put answers {blob} on a hosted host and that wrapper is the only envelope expected",
  );
}


export interface CachedArchive {
  blob: string;
  size: number;
  members: readonly ArchiveMember[];
  /** The member whose base name matches, or a name error that says why not. */
  find(basename: string): ArchiveMember;
  /** One member's text, in chunks. */
  text(member: ArchiveMember): AsyncGenerator<string>;
  /** One member whole, for a small JSON document. */
  bytes(member: ArchiveMember): Promise<Uint8Array>;
  /**
   * Several whole members per host call (`archive.read`).
   *
   * Returns a map from member index to bytes. Members that do not fit in one call's ceiling are
   * read across several calls, so the caller never has to do the arithmetic.
   *
   * Why it exists: `archive.open` costs one host crossing plus a cache ownership check and a
   * directory lookup each time, and a Hasheous dump is thousands of 37 KiB JSON members. Measured
   * one at a time, a 417-member dump took ~200 ms per member; batched it is a fraction of that.
   */
  bytesMany(members: readonly ArchiveMember[]): Promise<Map<number, Uint8Array>>;
}

/** The extract answer, checked — a host that mis-shapes it must not read as a digest mismatch. */
function toExtractResult(value: unknown): ArchiveExtractResult {
  if (typeof value !== "object" || value === null) throw new Error("archive.extract returned no result");
  const shaped = value as { ref?: unknown; size?: unknown; sha1?: unknown; md5?: unknown; crc32?: unknown };
  if (typeof shaped.ref !== "string" || !shaped.ref.startsWith("blob:")) {
    throw new Error("archive.extract returned no blob reference");
  }
  if (typeof shaped.sha1 !== "string" || typeof shaped.crc32 !== "string") {
    throw new Error("archive.extract returned no digests");
  }
  return {
    ref: shaped.ref,
    size: typeof shaped.size === "number" ? shaped.size : 0,
    sha1: shaped.sha1,
    md5: typeof shaped.md5 === "string" ? shaped.md5 : "",
    crc32: shaped.crc32,
  };
}

/**
 * Something to run around every large write into the library cache.
 *
 * **Why a guard, and why here.** Ether evicts a library's blobs least-recently-*opened* first
 * (`internal/blobcache/blobcache.go`, `Sweep`), and a plugin can delete a blob (`cache.delete`, which
 * `discard.ts` uses) but cannot pin or rank one, so the guard stays as the safety net (ADR-0030).
 * Every download and extract this plugin makes is newer than the small verified ROMs it exists to
 * keep, so before temporaries were deleted each one evicted the ROMs before its own older
 * temporaries: measured live, 39 of 41 verified blobs were gone. The one lever is the order: a blob
 * opened after a temporary was written outlives it. The guard refreshes what is worth keeping
 * before the write, so the write evicts older temporaries instead. When it does so is the guard's
 * rule, not this module's (`intake/keep.ts`, `KEEP_EVERY_BYTES`): rarely, because the write is often
 * a game's download that a player is waiting on (ADR-0068).
 *
 * Registered rather than imported because what is "worth keeping" is the intake's knowledge
 * (`intake/keep.ts`), and this module sits below it.
 */
export interface CacheWriteGuard {
  /** Before a download or extract. */
  before(host: Host): Promise<void>;
  /** After it, with the bytes it stored. */
  after(host: Host, bytes: number): Promise<void>;
}

let writeGuard: CacheWriteGuard | null = null;

/** Install the guard every large cache write runs through; returns the one it replaced. */
export function setCacheWriteGuard(guard: CacheWriteGuard | null): CacheWriteGuard | null {
  const previous = writeGuard;
  writeGuard = guard;
  return previous;
}

/**
 * Run one large cache write inside the guard.
 *
 * A guard that fails costs nothing but its protection: the write is what the caller asked for, and
 * a missed refresh only means the cache evicts in its own order this once.
 *
 * **A `temporary` write is not counted** (ether#631; ADR-0030). The caller deletes it when it has finished with it, so it does not stay in the
 * namespace to push the kept blobs out; what the guard counts towards its next refresh is what
 * stays. It still runs `before`, so a refresh already due happens first.
 */
export async function guardedCacheWrite<T extends { size: number }>(
  host: Host,
  write: () => Promise<T>,
  options: { temporary?: boolean } = {},
): Promise<T> {
  const guard = writeGuard;
  if (guard !== null) {
    try {
      await guard.before(host);
    } catch {
      // See above: the write still happens.
    }
  }
  const result = await write();
  if (guard !== null && options.temporary !== true) {
    try {
      await guard.after(host, result.size);
    } catch {
      // A missed count only makes the next refresh later.
    }
  }
  return result;
}

/**
 * Set once the host refuses a write to {@link TEMPORARY_KEY}, so later writes go straight to the
 * library namespace instead of being refused first. Per instance; a fresh instance asks again.
 */
let temporaryRefused = false;

/** For tests: forget that the temporaries namespace was refused. */
export function resetTemporaryNamespace(): void {
  temporaryRefused = false;
}

/**
 * Whether a host error is Ether refusing the cache key itself (`cacheWriteCheck`: the key names no
 * kind this manifest declares), as opposed to the download or the quota failing.
 *
 * The check runs **before** the fetch opens (`HTTPFetchToCache`), so a refused write has cost
 * nothing and retrying it under another key downloads once, not twice.
 */
export function isCacheKeyRefusal(caught: unknown): boolean {
  const message = caught instanceof Error ? caught.message : String(caught);
  return /permission denied: cache/i.test(message);
}

/**
 * Whether large temporaries go to their own namespace. **Off: the manifest does not declare the
 * `scratch` kind** (ADR-0028, amended). Ether keeps a declared kind for ever (`ValidateMediaKindsUpgrade`
 * refuses an upgrade that drops one), shows it as a catalogue source, applies no quota or TTL to it
 * without a library, and does not purge its cache on uninstall, so the owner chose to wait for
 * ether#631 instead. The index is protected by being refreshed last before every large write
 * (`intake/keep.ts`). Tests switch it on to keep the namespace path working for that day.
 */
let temporaryNamespace = false;

/** Switch the temporaries namespace on or off. For tests, and for a manifest that declares the kind. */
export function useTemporaryNamespace(on: boolean): void {
  temporaryNamespace = on;
}

/**
 * Run a large write into the temporaries namespace (ADR-0028), or into `fallbackKey` when the host
 * refuses that key — an install whose manifest predates the `scratch` kind, or a host that does not
 * accept it. The fallback is the old behaviour, so a refusal costs protection, never the write.
 */
export async function intoTemporary<T>(write: (libraryKey: string) => Promise<T>, fallbackKey: string = LIBRARY_KEY): Promise<T> {
  if (temporaryNamespace && !temporaryRefused) {
    try {
      return await write(TEMPORARY_KEY);
    } catch (caught) {
      if (!isCacheKeyRefusal(caught)) throw caught;
      temporaryRefused = true;
      console.log(`[cache] the host refused ${TEMPORARY_KEY}; large temporaries go to ${fallbackKey} (ADR-0028)`);
    }
  }
  return await write(fallbackKey);
}

/** `archiveForChecking` was told not to download, and holds no recent copy of the archive. */
export class NotCachedError extends Error {
  constructor(name: string) {
    super(`${name} is not in the cache, and this call may not download it`);
    this.name = "NotCachedError";
  }
}

/** An archive that was fetched, and whose list of files could not be read. */
export class UnreadableArchive extends RewordedError {
  constructor(from: unknown) {
    super(from instanceof Error ? from.message : String(from), from);
  }
}

/** Where `archiveForChecking` keeps the archives it fetched recently. */
export const RECENT_ARCHIVES_KEY = "blob:v1:recent-archives";
const RECENT_ARCHIVES_KEPT = 16;
export const RECENT_ARCHIVE_MS = 60 * 60 * 1000;

/**
 * Bytes of temporary archive copies kept for reuse **besides the newest** (ADR-0030). The newest is
 * always kept, whatever its size, so the next file of the same set (the second disc in the same
 * archive, the next chip of a Neo Geo set) reuses it; older copies are deleted as soon as the
 * copies newer than them pass this.
 */
export const RECENT_TEMPORARY_BYTES = 1024 * 1024 * 1024;
let recentTemporaryBytes = RECENT_TEMPORARY_BYTES;

/**
 * A copy used this recently is kept whatever its size: another job is taking a set's files out of it,
 * one a call. Two sets over {@link RECENT_TEMPORARY_BYTES} prepared together deleted each other's
 * archive, and each downloaded its own again for every file. Longer than one file's extract takes. Not
 * while the cache is too small for them ({@link CACHE_TIGHT_KEY}).
 */
export const ARCHIVE_IN_USE_MS = 10 * 60 * 1000;

/**
 * Set for {@link CACHE_TIGHT_MS} when a file verified within that time was found evicted: the cache cannot
 * hold what is being prepared now, so only the newest archive is kept whatever its size. Two sets prepared
 * together in a cache of about three sets lost their verified discs to each other's archives for ever.
 * Ether tells a plugin neither its cache's limit nor what is in it (`docs/upstream/contract.md`), so an
 * eviction is the only sign.
 */
export const CACHE_TIGHT_KEY = "blob:v1:cache-tight";
export const CACHE_TIGHT_MS = 60 * 60 * 1000;

/** Note that a file verified at `verifiedAt` is gone from the cache ({@link CACHE_TIGHT_KEY}). */
export async function noteEvicted(host: Host, verifiedAt: string, now: number = Date.now()): Promise<void> {
  const age = now - Date.parse(verifiedAt);
  if (!(age >= 0 && age < CACHE_TIGHT_MS)) return;
  await Promise.resolve(host.kv.put(CACHE_TIGHT_KEY, String(now))).catch(() => undefined);
}

async function cacheIsTight(host: Host, now: number): Promise<boolean> {
  const at = Number((await host.kv.get(CACHE_TIGHT_KEY)) ?? Number.NaN);
  return now - at < CACHE_TIGHT_MS;
}

/** A hit moves a copy's time on only when it is this old, so a set's files do not each write the list. */
const ARCHIVE_TOUCH_MS = 60 * 1000;

/**
 * The member lists of archives this instance opened lately, by blob: a blob is named by its bytes, so a
 * list never goes stale. A set's files are taken out one a call, and each call listed the archive again.
 * What a list no longer says is that the blob is still cached: the extract finds that out
 * (`verifyInArchive` fetches the archive once more).
 */
const listedArchives = new Map<string, readonly ArchiveMember[]>();
const LISTED_ARCHIVES_KEPT = 4;
/** A longer list is not kept: a set's archive holds its discs or chips, and a pack is read by range. */
const LISTED_MEMBERS_KEPT = 512;

/** For tests: a smaller {@link RECENT_TEMPORARY_BYTES}, or `null` for the real one. */
export function setRecentTemporaryBytes(bytes: number | null): void {
  recentTemporaryBytes = bytes ?? RECENT_TEMPORARY_BYTES;
}

interface RecentArchive {
  url: string;
  blob: string;
  size: number;
  /** When it was fetched, or last used by a job. */
  at: number;
  /**
   * The copy is in the library namespace, where Ether can serve it. Absent on a copy in the
   * temporaries namespace.
   */
  durable?: boolean;
}

/**
 * Parallel range connections asked for a download (ether#851). archive.org limits each connection;
 * measured 2026-11-27 on one public archive.org file, 25 s a count, two rounds in opposite orders
 * (MB/s): 1 → 0.85, 0.41; 2 → 3.18, 2.64; 4 → 4.20, 4.11; 6 → 6.08, 6.77; 8 → 6.47, 6.41. Six is
 * where it levels off, and Ether allows at most six per storage host anyway (`DefaultMaxFetchPerHost`,
 * shared only by other parallel downloads from that host, not by ordinary fetches).
 */
export const FETCH_CONNECTIONS = 6;

/**
 * Downloads into the host's cache and reads back by range.
 *
 * `libraryKey` is `core.PluginLibraryKey(plugin, kind)` — the host derives the
 * cache namespace from it and refuses a key that is not one of our own kinds, so
 * it is a constructor argument rather than something each call can vary.
 */
export class BlobStore {
  private readonly host: Host;
  private readonly libraryKey: string;
  private readonly headers: Record<string, string>;

  constructor(host: Host, libraryKey: string, headers: Record<string, string> = {}) {
    this.host = host;
    this.libraryKey = libraryKey;
    this.headers = headers;
  }

  /**
   * Store bytes in the plugin's own blob cache and return the ref.
   *
   * **Why this exists next to `kv`.** A plugin has 50 MB of KV, shared with everything it
   * remembers — for this one, a 27.7 MB catalogue index. The cache is a different budget
   * entirely (2 GiB per library, `cache.put`), so anything that is *bytes* rather than a *fact*
   * belongs here. Measured on a real install: a dump's signature pile is tens of megabytes, and
   * three dumps could not be ingested at all because the pile and the index could not both fit.
   *
   * The bytes do pass through the guest to get here, so a caller with a lot of them should
   * write a few pieces rather than one enormous value.
   */
  async put(name: string, data: Uint8Array): Promise<string> {
    const ref = await this.store(name, data);
    noteKept(ref);
    return ref;
  }

  /**
   * Bytes this store will delete once it has finished with them (`discard`): `put` notes its ref as
   * kept, which `discard` then leaves alone. An archive written to be checked or extracted from.
   */
  async putTemporary(name: string, data: Uint8Array): Promise<string> {
    return await this.store(name, data);
  }

  /** `put` without noting the ref as kept: for a temporary this store deletes itself (`rescue`). */
  private async store(name: string, data: Uint8Array): Promise<string> {
    const service = this.host.cache;
    // **`{bodyBase64}`, not the raw bytes.** The hosted `cache.put` tries the third argument as
    // a JSON *string* first, then as `{body}`/`{bodyBase64}`; a `Uint8Array` reaches it as
    // `{"0":12,"1":45,…}` because the guest shim `JSON.stringify`s its arguments. Neither shape
    // matches, so it stored **zero bytes** — measured on a live install, every blob this plugin
    // had ever cached was the SHA-256 of the empty string (`e3b0c442…`), which is why LaunchBox
    // reported 387 entries per platform and then had no descriptions or covers to serve.
    const envelope = { bodyBase64: base64Encode(toBytes(data)) };
    return normaliseRef(await service.put(this.libraryKey, name, envelope as unknown as Uint8Array));
  }

  /**
   * Store text in the blob cache as its UTF-8 bytes, and return the ref.
   *
   * **Handed over as a string, encoded by the host.** `cache.put` stores a string argument as its
   * UTF-8 (`hosted.go`; LaunchBox relies on the same). {@link put} takes bytes, so text going
   * through it was encoded to UTF-8 and then to base64 by a guest loop over every byte, ~5 µs a
   * character under QuickJS: measured live, that loop was most of the half of a dump slice's
   * parse time that its own timers did not account for.
   *
   * `temporary` leaves the ref unnoted, as {@link putTemporary} does: a text the caller deletes itself.
   */
  async putText(name: string, text: string, options: { temporary?: boolean } = {}): Promise<string> {
    const service = this.host.cache;
    const ref = normaliseRef(await service.put(this.libraryKey, name, text as unknown as Uint8Array));
    if (options.temporary !== true) noteKept(ref);
    return ref;
  }

  /**
   * Delete temporaries this store wrote and has finished with.
   * Anything a kept record names, or this instance kept, is left alone (`discard.ts`).
   */
  async discard(refs: readonly string[], why: string, released: readonly string[] = []): Promise<string[]> {
    return await discardTemporaries(this.host, refs, why, released);
  }

  /** Read a cached blob's first byte: throws when the cache no longer holds it. */
  async touch(blob: string): Promise<void> {
    await this.host.cache.read(blob, { offset: 0, length: 1 });
  }

  /** Read a whole cached blob back, for a caller that wrote it with `put`. */
  async read(blob: string): Promise<Uint8Array> {
    return toBytes(await this.host.cache.open(blob));
  }

  /**
   * Download a URL into the cache. Throws rather than returning a partial file.
   *
   * **Durable unless `temporary`.** A durable download goes to this store's library namespace,
   * which is where Ether opens a playable `blobRef` from — a verified ROM downloaded directly is
   * served as itself. A temporary one (an archive fetched to check one member, a DAT or dump read
   * once by an import) goes to the temporaries namespace when this store is the library's, so it
   * can evict only other temporaries (ADR-0028). Either way it runs inside the write guard.
   */
  async fetch(url: string, name: string, options: { temporary?: boolean; member?: string; timeoutMs?: number } = {}): Promise<FetchCacheResult> {
    // Merged rather than replaced: `headers` carries the caller's own requirements (a user
    // agent for a host that insists on one), and the account is an addition to them. The account
    // signs archive.org URLs only; a 401/403 while signed in (Ether throws `fetchToCache HTTP
    // 401`) is retried after a fresh sign-in and then without it (`withArchiveAccount`).
    const download = async (libraryKey: string) =>
      // @marketplace url.startsWith("copy:") ? await this.host.http.fetchToCache(await copyRequest(this.host, url, libraryKey, name, options.timeoutMs ?? FETCH_TIMEOUT_MS)) :
      await withArchiveAccount(this.host, url, async (auth) => {
        const headers = { ...this.headers, ...auth };
        return await this.host.http.fetchToCache({
          url,
          libraryKey,
          name,
          // A job's download may run to its deadline and continues where a dropped connection left
          // it (ether#730); a viewer path is held to ten minutes by Ether whatever is asked.
          timeoutMs: options.timeoutMs ?? FETCH_TIMEOUT_MS,
          // **One member of the ZIP at `url`, alone** (ether#1618): its bytes only, on the same
          // connections, inflated and CRC-checked by the host. Ether manages the ranges itself, so a
          // member is not resumed.
          ...(options.member === undefined ? { resume: true } : { member: options.member }),
          // **Six connections** (ether#851, `FETCH_CONNECTIONS`): archive.org limits each one. Ether
          // applies it only from a job or background call, to a server that answers ranges with a
          // strong validator, capped per host; one connection otherwise.
          connections: FETCH_CONNECTIONS,
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
        });
      });
    const result = await guardedCacheWrite(
      this.host,
      async () =>
        options.temporary === true && this.libraryKey === LIBRARY_KEY
          ? await intoTemporary(download, this.libraryKey)
          : await download(this.libraryKey),
      { temporary: options.temporary === true },
    );
    if (options.temporary !== true) noteKept(result.blob);
    // The host errors on a non-2xx, an overflow or a quota failure, so a result
    // that arrives is a complete file. A zero size is still a bug worth naming:
    // it would otherwise parse as "an empty DAT" three calls later.
    if (!(result.size > 0)) throw new Error(`${url}: the host cached ${result.size} bytes`);
    return result;
  }

  /** Download a text source and hand back its digest and a chunked reader. */
  async text(url: string, name: string, options: { timeoutMs?: number } = {}): Promise<CachedFile> {
    // Read once by the import that asked for it; what it keeps is the index it builds.
    const result = await this.fetch(url, name, { ...options, temporary: true });
    return { ...result, text: () => this.readText(result.blob, result.size) };
  }

  /** Download a ZIP and list its members. A temporary: a dump an import reads, slice by slice. */
  async archive(url: string, name: string): Promise<CachedArchive> {
    const result = await this.fetch(url, name, { temporary: true });
    return this.reopen(result.blob, result.size, url);
  }

  /**
   * An archive to check members of: the copy fetched within the last hour when there is one,
   * otherwise a fresh download.
   *
   * **For verification only.** `fetchToCache` always performs the GET, so preparing a set one file
   * per call downloaded the set's archive once per file: 13 times for one Neo Geo set, measured live.
   * Every member taken from it is still checked against the catalogued digest, so a copy the source
   * has since replaced can cause a miss, never a wrong match. An import must not use this: it has
   * to see the bytes the source serves now.
   *
   * The recent copies live behind **one** KV key, a short list, so the number of keys stays fixed
   * however many games are played.
   *
   * **A temporary, unless `durable`** (ADR-0028). Checking a member extracts it into the library
   * namespace itself (`extract`), so the archive is only read: it goes to the temporaries
   * namespace, where a 1.2 GB disc set evicts other temporaries rather than the index. A caller that
   * will hand the *archive* to Ether as a container volume says `durable`, because Ether opens a
   * volume's `blobRef` from the item's library namespace only; a recent copy that is not there is
   * then fetched again.
   */
  async archiveForChecking(
    url: string,
    name: string,
    now: () => number = Date.now,
    options: {
      cachedOnly?: boolean;
      durable?: boolean;
      /** The caller copes with a listed copy that is gone (`listedArchives`), so its list need not be read again. */
      mayBeGone?: boolean;
      /** How to get the archive into the cache when `url` cannot simply be downloaded (`ranged-zip.ts`); a temporary. */
      fetch?: () => Promise<{ blob: string; size: number }>;
    } = {},
  ): Promise<CachedArchive> {
    const durable = options.durable === true;
    const all = await this.readRecentArchives();
    const recent = all.filter((entry) => now() - entry.at < RECENT_ARCHIVE_MS);
    const hit = recent.find((entry) => entry.url === url && (!durable || entry.durable === true));
    if (hit !== undefined) {
      try {
        const reopened = await this.reopen(hit.blob, hit.size, url, options.mayBeGone === true ? listedArchives.get(hit.blob) : undefined);
        // Copies past their hour are deleted here, the hit moved to the front and its time moved on,
        // so a copy in use is kept (`ARCHIVE_IN_USE_MS`). Not on a playback call (`cachedOnly`): it has
        // no budget to spend on anything but its answer, and the next job call prunes instead.
        if (options.cachedOnly !== true && (recent.length < all.length || now() - hit.at >= ARCHIVE_TOUCH_MS)) {
          await this.keepRecent(all, [{ ...hit, at: now() }, ...recent.filter((other) => other !== hit)], now());
        }
        return reopened;
      } catch (caught) {
        // Evicted from the cache since: download it again below. One that is held and cannot be read is not
        // better for being downloaded again.
        if (!/blob not found/.test(String((caught as { message?: unknown })?.message ?? caught))) throw new UnreadableArchive(caught);
      }
    }
    // **A playback call never downloads** (`cachedOnly`): a fetch's cost is the network's, not
    // this call's, so no remaining budget can be said to cover it. The caller defers to a job.
    if (options.cachedOnly === true) throw new NotCachedError(name);
    const result = options.fetch !== undefined && !durable ? await options.fetch() : await this.fetch(url, name, { temporary: !durable });
    const entry: RecentArchive = { url, blob: result.blob, size: result.size, at: now(), ...(durable ? { durable } : {}) };
    await this.keepRecent(all, [entry, ...recent.filter((other) => other.url !== url)], now());
    try {
      return await this.reopen(result.blob, result.size, url);
    } catch (caught) {
      // What was answered for it may not be the archive, so the next try downloads it again.
      if (archiveFailure(caught) === "damaged") await this.forgetArchive(url);
      throw new UnreadableArchive(caught);
    }
  }

  /**
   * Write the recent-archives list, newest first, and delete the temporary copies it no longer
   * names (ADR-0030).
   *
   * At most {@link RECENT_ARCHIVES_KEPT} entries, and temporary copies are also bounded by bytes: the
   * newest is always kept, and any in use ({@link ARCHIVE_IN_USE_MS}) while the cache has room, so the next file of the same set
   * reuses it, and older ones only while those newer than them total under {@link RECENT_TEMPORARY_BYTES}.
   * A durable copy is never deleted: Ether serves it as a container volume. The list is written
   * before anything is deleted, so it never names a copy that is gone on purpose.
   */
  private async keepRecent(all: readonly RecentArchive[], candidates: readonly RecentArchive[], now: number): Promise<void> {
    let newest = true;
    let bytes = 0;
    // Asked only when a copy over the size kept is there because it is in use.
    const temporaries = candidates.filter((entry) => entry.durable !== true);
    const over = temporaries.slice(1).reduce((sum, entry) => sum + entry.size, 0) > recentTemporaryBytes;
    const inUseMs = over && (await cacheIsTight(this.host, now)) ? 0 : ARCHIVE_IN_USE_MS;
    const list = candidates.slice(0, RECENT_ARCHIVES_KEPT).filter((entry) => {
      if (entry.durable === true) return true;
      if (newest) {
        newest = false;
        return true;
      }
      if (bytes + entry.size > recentTemporaryBytes) return now - entry.at < inUseMs;
      bytes += entry.size;
      return true;
    });
    const text = JSON.stringify(list);
    if (text === JSON.stringify(all)) return;
    try {
      await this.host.kv.put(RECENT_ARCHIVES_KEY, text);
    } catch {
      // A missed note only costs the next call a download, and nothing is deleted below.
      return;
    }
    const named = new Set(list.map((entry) => entry.blob));
    const dropped = [...all, ...candidates].filter((entry) => entry.durable !== true && !named.has(entry.blob));
    await this.discard(
      dropped.map((entry) => entry.blob),
      "archives fetched to check a member",
    );
  }

  /** Every well-formed entry of the recent-archives list, whatever its age. */
  private async readRecentArchives(): Promise<RecentArchive[]> {
    try {
      const parsed = JSON.parse((await this.host.kv.get(RECENT_ARCHIVES_KEY)) ?? "[]") as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (entry): entry is RecentArchive =>
          typeof entry?.url === "string" &&
          typeof entry?.blob === "string" &&
          typeof entry?.size === "number" &&
          typeof entry?.at === "number",
      );
    } catch {
      return [];
    }
  }

  /** Forget the recent copy of `url`: it was found gone from the cache, so the next call downloads it. */
  async forgetArchive(url: string): Promise<void> {
    const all = await this.readRecentArchives();
    const gone = all.filter((entry) => entry.url === url);
    for (const entry of gone) listedArchives.delete(entry.blob);
    if (gone.length > 0) await this.host.kv.put(RECENT_ARCHIVES_KEY, JSON.stringify(all.filter((entry) => entry.url !== url)));
  }

  /**
   * Delete the recent archive copies past their hour, and those over the size kept that no job uses any
   * more. Run by maintenance, so a copy fetched by the last prepare of the day does not wait for the
   * next one.
   */
  async pruneRecentArchives(now: () => number = Date.now): Promise<void> {
    const all = await this.readRecentArchives();
    const recent = all.filter((entry) => now() - entry.at < RECENT_ARCHIVE_MS);
    if (all.length > 0) await this.keepRecent(all, recent, now());
  }

  /**
   * Extract one archive member into the plugin's own cache and report its digests.
   *
   * **This is what makes a SHA-1-only record servable.** The guest has no hashing, so before
   * `archive.extract` the only way to check a member was to read it out 1 MiB at a time and CRC it
   * here — and a record publishing SHA-1 with no CRC32 had nothing to check at all. The host
   * streams the member into the cache and hashes as it writes, so a disc-image member never
   * touches guest memory.
   */
  async extract(blob: string, member: { index: number; name: string }): Promise<ArchiveExtractResult> {
    const service = this.host.archive;
    // **Into this store's namespace, named.** Without a key Ether writes the member next to its
    // archive (`resolveExtractTarget`), which is now the temporaries namespace; a verified member
    // is served by its `blobRef`, and Ether opens that from the library's namespace only.
    return await guardedCacheWrite(this.host, async () =>
      toExtractResult(await service.extract(blob, member.index, { libraryKey: this.libraryKey })),
    );
  }

  /**
   * Read an archive that is **already** in the host cache, without fetching it again.
   *
   * `http.fetchToCache` always performs the GET: `blobcache.Cache.HostBackends` streams
   * into a namespace and never checks whether the name is already there. So calling
   * `archive()` once per slice re-downloads the whole dump per slice.
   *
   * **Measured, and smaller than expected**: removing that redundant download changed a
   * 600-member slice from 533 s to 516 s. It is worth doing — a 28 MB dump fetched ten
   * times is real traffic — but the download was never the bottleneck. The cost is inside
   * each `archive.open`, which re-lists the whole archive on every call (see
   * `openDump`). Do not read this as a performance fix.
   *
   * The ref can go stale — the namespace has a quota and may evict — so a failure here
   * is the caller's cue to fall back to `archive()` and pay again.
   */
  async reopen(blob: string, size: number, url: string, listed?: readonly ArchiveMember[]): Promise<CachedArchive> {
    const members = listed ?? (await listMembers(this.host, blob, url, size));
    if (listed === undefined && members.length <= LISTED_MEMBERS_KEPT) {
      listedArchives.set(blob, members);
      while (listedArchives.size > LISTED_ARCHIVES_KEPT) listedArchives.delete(listedArchives.keys().next().value!);
    }
    return {
      blob,
      size,
      members,
      find: (basename) => findMember(members, basename),
      text: (member) => this.readMemberText(blob, member),
      bytes: (member) => this.readMember(blob, member),
      bytesMany: (wanted) => this.readMembers(blob, wanted),
    };
  }

  /**
   * Several members' bytes, batched into as few host calls as the ceiling allows.
   *
   * The ceiling is `readBytes` (96 MiB on our grant) and a call also accepts at most 4,096 reads, so
   * a batch is bounded by **both**: a dump of 37 KiB members is bounded by the count, and a dump of
   * large members by the bytes. Sizing this from the live grant rather than a constant is what stops
   * the host answering an error instead of bytes.
   *
   * **A member larger than the ceiling is not sent at all** — it is read through `bytes()`, which
   * chunks it. Sending it would either be refused or, if the host ever switched to truncating, hand
   * back a partial member that parses as corrupt JSON.
   */
  private async readMembers(blob: string, wanted: readonly ArchiveMember[]): Promise<Map<number, Uint8Array>> {
    const out = new Map<number, Uint8Array>();
    const archive = this.host.archive;
    const ceiling = await readCeiling(this.host);

    let batch: Array<{ member: number; offset: number; length: number }> = [];
    let bytes = 0;
    let oversized: ArchiveMember[] = [];

    const flush = async (): Promise<void> => {
      if (batch.length > 0) {
        for (const result of await archive.read(blob, batch)) out.set(result.member, readResultBytes(result));
        batch = [];
        bytes = 0;
      }
      // Members too big for a batch go one at a time, chunked, so a 74 MiB XML does not fail the
      // whole dump.
      for (const member of oversized) {
        out.set(member.index, await this.readMember(blob, member));
      }
      oversized = [];
    };

    for (const member of wanted) {
      if (member.size > ceiling) {
        oversized.push(member);
        continue;
      }
      if (batch.length >= MAX_BATCH_READS || bytes + member.size > ceiling) {
        await flush();
      }
      batch.push({ member: member.index, offset: 0, length: member.size });
      bytes += member.size;
    }
    await flush();
    return out;
  }


  /** A cached blob's text, in read-ceiling chunks. */
  async *readText(blob: string, size: number): AsyncGenerator<string> {
    const cache = this.host.cache;
    yield* this.decodeChunks(async (range) => toBytes(await cache.read(blob, range)), size);
  }

  /** One archive member's text, in read-ceiling chunks. */
  async *readMemberText(blob: string, member: ArchiveMember): AsyncGenerator<string> {
    const archive = this.host.archive;
    yield* this.decodeChunks(
      async (range) => toBytes(await archive.open(blob, member.index, range)),
      member.size,
    );
  }

  /** One archive member, whole. Only for documents known to be small. */
  async readMember(blob: string, member: ArchiveMember): Promise<Uint8Array> {
    const out = new Uint8Array(member.size);
    const chunk = await readCeiling(this.host);
    let offset = 0;
    while (offset < member.size) {
      const length = Math.min(chunk, member.size - offset);
      const part = toBytes(await this.host.archive.open(blob, member.index, { offset, length }));
      if (part.length === 0) break; // EOF before the declared size: stop, do not loop
      out.set(part, offset);
      offset += part.length;
    }
    return out.subarray(0, offset);
  }

  /**
   * Read `size` bytes in host-sized pieces and decode them as text.
   *
   * A partial read is treated as the end: the alternative is a retry loop that
   * hides a truncated member behind apparently healthy parsing.
   */
  private async *decodeChunks(
    read: (range: { offset: number; length: number }) => Promise<Uint8Array>,
    size: number,
  ): AsyncGenerator<string> {
    const decoder = new Utf8Decoder();
    const chunk = await readCeiling(this.host);
    let offset = 0;
    let reads = 0;
    while (offset < size) {
      const length = Math.min(chunk, size - offset);
      const part = await read({ offset, length });
      if (part.length === 0) {
        // A zero-byte answer at offset 0 for a blob the host said was `size` bytes is not a
        // short file, it is a host that could not hand the bytes over — and the caller would
        // otherwise report "the file is empty", which sends the reader to the source. Observed
        // exactly this on a real Ether instance from a scheduled call.
        if (reads === 0 && size > 0) {
          throw new Error(
            `the host answered 0 bytes for a ${size}-byte cached blob; ` +
              "fetchToCache succeeded but cache.read returned nothing",
          );
        }
        break;
      }
      reads += 1;
      const text = decoder.decode(part);
      if (text) yield text;
      offset += part.length;
    }
    const tail = decoder.decode(new Uint8Array(0), true);
    if (tail) yield tail;
  }
}

/**
 * Why Ether flags a member with this name `unsafe` in `archive.list`, or `""` when it does not.
 *
 * **Ether's rule, copied, not approximated** (`archiveNameReason`,
 * `internal/plugins/host_archive.go`): an empty name, one over 1,024 bytes, a NUL, a backslash, an
 * absolute path (`/…` or `C:/…`), or a noncanonical path (`path.Clean` changes it: an empty, `.` or
 * `..` segment). One trailing `/` is ignored; a colon is allowed. The reasons are Ether's own words.
 *
 * The flag is information only: Ether opens such a member by index (ether#632). The test host uses
 * this to flag its listings as Ether does.
 */
export function archiveNameRefusal(raw: string): string {
  const name = raw.endsWith("/") ? raw.slice(0, -1) : raw;
  if (name === "") return "empty name";
  if (name.length > 341 && utf8Length(name) > 1024) return "name exceeds 1024 bytes";
  if (name.includes("\0")) return "name contains NUL";
  if (name.includes("\\")) return "name contains a backslash";
  if (name.startsWith("/") || /^[A-Za-z]:\//.test(name)) return "absolute path";
  for (const segment of name.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      return "name contains traversal or noncanonical path segments";
    }
  }
  return "";
}

/**
 * List an archive's members, naming the one refusal Ether makes that a caller
 * cannot work around.
 *
 * `internal/plugins/host_data.go` rejects a ZIP wholesale when **any** member
 * name is unsafe — a colon, a backslash, a leading `/`, a `..` segment. One
 * game called `Arduventure: Trail of the Blade` therefore costs the reader all
 * 426 members of the Arduboy dump, and the raw answer is
 * `__ETHER_FAULT__{"code":"host_error","message":"plugins: unsafe ZIP member
 * name"}`, which says nothing about which source or why. There is no fallback:
 * the guest has no inflater, so a refused archive is a source we cannot use.
 */
async function listMembers(
  host: BlobStore["host"],
  blob: string,
  url: string,
  size: number,
): Promise<ArchiveMember[]> {
  try {
    return await host.archive.list(blob);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (/unsafe ZIP member name/i.test(reason)) {
      throw new Error(
        `${url}: Ether refuses this archive because one of its member names holds a character ` +
          'it will not unpack (a colon, a backslash, a leading "/" or a ".." segment). ' +
          "It rejects the whole ZIP rather than the one member, and the guest has no inflater " +
          "to fall back on, so no file in it can be read",
      );
    }

    // **A size refusal is the one host answer that names no numbers.**
    //
    // `plugins: ZIP directory exceeds owner limits or has unsupported layout` is what a real
    // install reported for the Amiga dump, and it reads as our bug rather than as a limit an
    // operator can raise. The count is four bytes in the archive's end-of-directory record, so
    // measure it and put it in the sentence. This costs one 64 KiB read, only on the failure
    // path, from a blob that is already cached.
    if (/exceeds owner limits|too many members|archive directory exceeds/i.test(reason)) {
      throw new RewordedError(explainArchiveRefusal(url, await countZipMembers(host, blob, size), (await ownerLimits(host)).members, size), error);
    }
    // **Nor does a refusal over the files' sizes** (ADR-0065): Ether refuses the whole archive when
    // one file is over "File inside an archive" or all of them are over "Archive total".
    if (ARCHIVE_SIZE_REFUSAL.test(reason)) {
      throw new RewordedError(explainArchiveSizeRefusal(url, await ownerLimits(host), reason), error);
    }
    throw error;
  }
}

/**
 * How many members a ZIP declares, from its end-of-directory record.
 *
 * Best effort on purpose: the archive has just been refused, and failing to *measure* it must
 * not replace the reason it was refused. `null` means "not known", which the message handles.
 *
 * ZIP64 puts `0xffff` in the classic count field and the real number in the ZIP64 record, so
 * a 65,535 reading is treated as unknown rather than as a fact — that is the one value which
 * is certainly a sentinel and certainly not a useful answer here.
 */
async function countZipMembers(
  host: BlobStore["host"],
  blob: string,
  size: number,
): Promise<number | null> {
  if (!(size > 22)) return null;

  // 22 is a minimal EOCD; 65,557 is the record plus the longest comment it can carry.
  const length = Math.min(65_557, size);
  let tail: Uint8Array;
  try {
    tail = toBytes(await host.cache.read(blob, { offset: size - length, length }));
  } catch {
    return null;
  }

  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  for (let at = tail.length - 22; at >= 0; at -= 1) {
    if (view.getUint32(at, true) !== 0x06054b50) continue;
    const count = view.getUint16(at + 10, true);
    return count === 0xffff ? null : count;
  }
  return null;
}

/**
 * Pick a member by base name.
 *
 * A dump names its files in ways we do not control, so the match is on the last
 * path segment. More than one match is an error: guessing would silently ingest
 * the wrong platform under the right name.
 */
export function findMember(members: readonly ArchiveMember[], basename: string): ArchiveMember {
  const wanted = basename.toLowerCase();
  const matches = members.filter((member) => {
    const name = member.name.toLowerCase();
    const slash = name.lastIndexOf("/");
    return (slash >= 0 ? name.slice(slash + 1) : name) === wanted;
  });
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0) {
    throw new Error(`the archive has no member named ${basename}`);
  }
  throw new Error(`the archive has ${matches.length} members named ${basename}`);
}
