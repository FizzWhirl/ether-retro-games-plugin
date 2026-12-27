// An in-memory Ether, for tests and the dev server.
//
// It answers every service the plugin calls, so a route that reaches for
// something unexpected fails here rather than in production. Where the real host
// is async it stays sync; where the real host has a cap it enforces something
// shaped like it.
//
// Two services are emulated rather than stubbed, because the plugin depends on
// them for every source and every downloaded file:
//
//   * `fetchToCache` streams into the blob map and reports crc32/md5/sha1 from
//     one pass, so a test can assert the digests the plugin compared.
//   * `archive.*` reads a real ZIP built by `digest.ts`, so a Hasheous-shaped
//     dump exercises the same code path a live one would.
//
// This module is Node-only on purpose. It imports `node:crypto` and `node:zlib`,
// neither of which exists in the guest.

import { HOST_DEFAULT_CEILINGS } from "../limits.ts";
import {
  type ArchiveMember,
  type ArchiveService,
  type CacheService,
  type StagedFile,
  type DataRange,
  type FetchCacheRequest,
  type FetchManyAnswer,
  type FetchCacheResult,
  type FoldersService,
  type FrontendService,
  type Host,
  type HostFetchRequest,
  type HostFetchResponse,
  type HttpService,
  type KindItemInput,
  type KindsService,
  type KvService,
  type PluginRuntimeLimits,
  type StreamTicketOptions,
} from "../host.ts";
import { base64Decode, base64Encode, utf8Encode } from "../sources/bytes.ts";
import { crc32, md5, sha1, sha256, zipDirectory, zipMemberBytes } from "./digest.ts";
import { archiveNameRefusal } from "../sources/blob.ts";
import { LIBRARY_KEY } from "../library.ts";
import { PairingDouble } from "./pairing.ts";

/** The read ceiling this double reports unless told otherwise: Ether's floor (`DataReadBytes`). */
export const DEFAULT_READ_BYTES = 8 << 20;

/**
 * The bytes a `cache.put` argument carries, decoded the way the hosted host decodes them.
 *
 * Mirrors `internal/plugins/hosted.go`: a bare string is the body, `{body}` is text,
 * `{bodyBase64}` is binary. Anything else is the bug this exists to make visible.
 *
 * **The argument is JSON round-tripped first, because the guest binding does that.** Ether's
 * hosted shim `JSON.stringify`s the arguments of every host call, so a `Uint8Array` reaches the
 * host as `{"0":12,"1":45,…}` and matches no accepted shape — the host then stores **zero bytes**
 * without failing. A double that accepted the raw array let exactly that bug through: measured on
 * a live install, a LaunchBox platform recorded `entries: 387, size: 287218` while its blob was
 * `blob:e3b0c442…`, the SHA-256 of the empty string, so descriptions silently did not exist.
 *
 * So this reproduces the wire format rather than the caller's intent, and stores an empty blob for
 * a shape the host does not understand — the same silent outcome, in a place a test can see.
 */
function cachePutBytes(value: unknown): Uint8Array {
  // A `Uint8Array` has no JSON representation of its own; stringify then parse turns it into the
  // numeric-keyed object the host actually receives.
  const wired: unknown =
    typeof value === "string" ? value : JSON.parse(JSON.stringify(value ?? null));
  if (typeof wired === "string") return utf8Encode(wired);
  if (wired !== null && typeof wired === "object" && !Array.isArray(wired)) {
    const shaped = wired as { body?: unknown; bodyBase64?: unknown };
    if (typeof shaped.bodyBase64 === "string") return base64Decode(shaped.bodyBase64);
    if (typeof shaped.body === "string") return utf8Encode(shaped.body);
    // A numeric-keyed object, i.e. raw bytes on the wire. The host stores nothing here, so neither
    // does this — returning them would make the double believe bytes were saved.
    if (Object.keys(shaped).every((key) => /^\d+$/.test(key))) return new Uint8Array(0);
  }
  throw new Error(
    `cache.put takes a string, {body} or {bodyBase64}; got ${JSON.stringify(wired)}`,
  );
}

export interface NetworkResource {
  bytes: Uint8Array;
  contentType?: string;
  /** Answer 200 to a Range request, the way a server that ignores ranges does. */
  noRanges?: boolean;
  /** A status other than 200 for a whole-body GET (a 403 rate limit, say); the bytes are its body. */
  status?: number;
  /** Extra response headers for a whole-body GET. */
  headers?: Record<string, string>;
}

export interface MemoryHostOptions {
  files?: Record<string, { size: number; sha1: string }>;
  /** A fake network: URL to bytes, with an optional declared content type. */
  network?: Record<string, NetworkResource>;
  /**
   * The per-call read ceiling this host enforces, as `runtime.limits().readBytes`. Defaults to
   * {@link DEFAULT_READ_BYTES}; a read or batch sized from a constant instead of the grant fails
   * loudly here rather than in production.
   */
  readBytes?: number;
  /**
   * The library cache's quota, enforced the way `blobcache.Namespace.Sweep` does: after a write
   * takes the total over it, blobs are dropped **least recently opened first**, where a write and
   * every read (`cache.read`/`open`, `archive.*`) count as an open. Absent means no quota.
   */
  cacheQuotaBytes?: number;
  /**
   * The cache keys a write may name, as Ether's `cacheWriteCheck` allows only this plugin's own
   * kinds; any other key is refused with Ether's words, before anything is fetched. Absent means
   * every key is accepted. Each key is its own namespace with its own quota, as in Ether.
   */
  cacheKeys?: string[];
  /**
   * The owner's limits as `runtime.limits()` reports them (`fetchBytes`, `archiveMemberBytes`,
   * `archiveExpandedBytes`, `archiveMembers`); Ether's default for each one not given.
   */
  limits?: Pick<PluginRuntimeLimits, "fetchBytes" | "archiveMemberBytes" | "archiveExpandedBytes" | "archiveMembers">;
  /** The unit budget `runtime.limits()` reports, for a test of a viewer-sized call. */
  unitBudget?: number;
  /**
   * The library's Rules and the viewer's limits, as one predicate: `true` hides the item. Absent,
   * no Rule hides anything, and `kinds.visible` still answers only ids the item store holds.
   * `refuseVisible` stands in for a call Ether refuses (no `X-Ether-Viewer`, so no viewer in the
   * host's context).
   */
  rules?: (item: KindItemInput) => boolean;
  /**
   * A live answer for a request, tried before `network`: a fake server that reads the method, the
   * headers and the body (a login, a host that refuses a stale credential). Return `undefined` to
   * fall through to `network`; throw to stand in for a request that did not complete. For
   * `fetchToCache`, a non-2xx status throws `plugins: fetchToCache HTTP <n>` as Ether does, and a
   * 2xx caches the answer's bytes.
   */
  respond?: (request: HostFetchRequest) => FakeAnswer | undefined;
}

/** What a `respond` hook answers: a status and a text or byte body. */
export interface FakeAnswer {
  status: number;
  body: string | Uint8Array;
  headers?: Record<string, string>;
  /**
   * How long the server takes to answer, in ms. An `http.fetch` whose timeout is shorter fails as
   * Ether's does: its own `timeoutMs`, 30 s when it names none, and never more than 60 s
   * (`defaultHostHTTPFetchTimeout`, `maxHostHTTPFetchTimeout`). Nothing waits: the answer is either
   * given at once or refused at once.
   */
  takesMs?: number;
}

/** Ether's `http.fetch` timeouts (`internal/plugins/hosted.go`). */
const DEFAULT_FETCH_TIMEOUT_MS = 30_000;
const MAX_FETCH_TIMEOUT_MS = 60_000;

function encodeBody(bytes: Uint8Array): { body: string; bodyBase64?: string } {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { body: text };
  } catch {
    return { body: "", bodyBase64: Buffer.from(bytes).toString("base64") };
  }
}

function checkRange(range: DataRange, ceiling: number): void {
  if (!Number.isSafeInteger(range.offset) || range.offset < 0) {
    throw new Error("Data range needs a nonnegative integer offset");
  }
  if (!Number.isSafeInteger(range.length) || range.length <= 0 || range.length > ceiling) {
    throw new Error(`Data range length must be 1..${ceiling}`);
  }
}

/**
 * What a plugin write sees while another writer holds Ether's database: `store.errWriteGateTimeout`
 * (v0.3.16, `internal/store/write_gate.go`), wrapped as a `host_error` fault by the guest binding.
 */
export const LOCKED = "host_error: database is locked (waited 10s for this process's other writer)";

/** Ether's KV quota for a plugin (`KVQuotaBytes`, `KVQuotaKeys`). */
const KV_QUOTA_BYTES = 50 * 1024 * 1024;
const KV_QUOTA_KEYS = 10_000;

export class MemoryHost implements Host {
  private readonly store = new Map<string, string>();
  private readonly folderFiles: Map<string, { size: number; sha1: string }>;
  private readonly network: Record<string, NetworkResource>;
  private readonly declaredReadBytes: number | undefined;
  /** Replaceable by a test, as the network changes. */
  respond: MemoryHostOptions["respond"];

  /** The grant this double reports; its `readBytes` is the ceiling every read enforces. */
  readonly runtime: Host["runtime"];

  readBytes(): number {
    return this.declaredReadBytes ?? DEFAULT_READ_BYTES;
  }

  readonly kv: KvService;
  /** The KV quota `kv.usage()` reports; Ether's is 50 MiB and 10,000 keys. */
  kvQuotaBytes = KV_QUOTA_BYTES;
  kvQuotaKeys = KV_QUOTA_KEYS;
  readonly frontend: FrontendService;
  /** Ether's adapter pairing: Quick Connect requests, one-time codes and the tokens they mint. */
  readonly pairing = new PairingDouble();
  readonly folders: FoldersService;
  readonly http: HttpService;
  /** `http.fetch` as made here, to tell a test's own from it. */
  private readonly ownFetch: HttpService["fetch"];
  readonly cache: CacheService;
  readonly archive: ArchiveService;
  readonly kinds: KindsService;
  readonly settings: { get(): Record<string, unknown> };
  /** Every ticket minted, in order: what a route asked `frontend.streamURL` for. */
  readonly tickets: Array<{ itemRef: string } & StreamTicketOptions> = [];
  /**
   * The declared secrets, as Ether serves them.
   *
   * A `Map` rather than a fixed answer, because "no account configured" is the state every
   * install starts in and the interesting case is the one where a secret *is* saved.
   */
  readonly secrets = new Map<string, string>();
  readonly secret: { get(name: string): string };

  /** Every request the plugin made, so a test can assert what it asked for. */
  readonly requests: HostFetchRequest[] = [];
  /** `http.fetchMany` calls, so a test can tell requests made together from one at a time. */
  fetchManyCalls = 0;
  /**
   * Every archive call made, so a test can assert *how* a dump was read.
   *
   * Needed because both paths produce the same catalogue: a test that only checked the games would
   * pass whether `archive.read` batched the work or the per-member fallback quietly did it one at a
   * time. Counting is the only way to tell "fast" from "correct but slow".
   */
  readonly archiveCalls: Array<"list" | "open" | "read" | "extract"> = [];
  /** Every `fetchToCache` call, in order. */
  readonly cached: FetchCacheRequest[] = [];
  /** Every `archive.extract` call, in order. */
  readonly extracted: Array<{ blobRef: string; member: number; name: string; libraryKey: string }> = [];
  /** Every `cache.delete` call, in order. */
  readonly deleted: string[] = [];

  /** Cache namespaces, by library key, each ref to its bytes: one per key, as `blobcache` keeps them. */
  private readonly spaces = new Map<string, Map<string, Uint8Array>>();
  /** When each blob was last written or read, on a counter, by namespace: the order the host's sweep uses. */
  private readonly lastOpen = new Map<string, Map<string, number>>();
  private openClock = 0;
  private readonly cacheQuotaBytes: number | undefined;
  private readonly cacheKeys: readonly string[] | undefined;
  /** The item store: kind -> external id -> item. A Map, like Ether's own. */
  private readonly itemsByKind = new Map<string, Map<string, KindItemInput>>();
  /** Upsert, delete and visible call counts, so a test can prove batching and removals. */
  readonly calls = { upserts: 0, deletes: 0, visible: 0 };
  /**
   * Errors the next plugin-storage writes throw, one per write, in order: `kv` for `kv.put` and
   * `kv.delete`, `cache` for `cache.put`. A write that throws stores nothing, as a refused Ether write
   * does. {@link LOCKED} is the message Ether's write gate fails a queued writer with.
   */
  readonly writeFaults: { kv: string[]; cache: string[] } = { kv: [], cache: [] };
  /** Writes attempted, including the ones a fault refused. */
  readonly writeAttempts = { kv: 0, cache: 0 };

  private fault(service: "kv" | "cache"): void {
    this.writeAttempts[service] += 1;
    const message = this.writeFaults[service].shift();
    if (message !== undefined) throw new Error(message);
  }
  /** Set to make `kinds.visible` refuse, as Ether does a call that carries no viewer. */
  refuseVisible: string | null = null;
  /** The Rules `kinds.visible` applies; changeable mid-test, as an owner edits them. */
  rules: ((item: KindItemInput) => boolean) | undefined;

  constructor(options: MemoryHostOptions = {}) {
    this.folderFiles = new Map(Object.entries(options.files ?? {}));
    this.network = options.network ?? {};
    this.respond = options.respond;
    this.declaredReadBytes = options.readBytes;
    this.cacheQuotaBytes = options.cacheQuotaBytes;
    this.cacheKeys = options.cacheKeys;
    this.runtime = {
      limits: () => ({
        memoryBytes: 384 * 1024 * 1024,
        readBytes: this.readBytes(),
        ...(options.unitBudget !== undefined ? { unitBudget: options.unitBudget } : {}),
        // Ether reports the grant on every path (`runtime_limits.go`); the defaults are its ceilings.
        fetchBytes: HOST_DEFAULT_CEILINGS.fetchBytes,
        archiveMemberBytes: HOST_DEFAULT_CEILINGS.archiveMemberBytes,
        archiveExpandedBytes: HOST_DEFAULT_CEILINGS.archiveExpandedBytes,
        archiveMembers: HOST_DEFAULT_CEILINGS.archiveMembers,
        ...options.limits,
      }),
    };

    this.kv = {
      get: (key) => this.store.get(key) ?? null,
      put: (key, value) => {
        this.fault("kv");
        // Ether's `kvPut`: refused whole when it would pass either limit, sized as `kv.usage()` sizes it.
        const size = (text: string | undefined): number => (text === undefined ? 0 : new TextEncoder().encode(text).length + 256);
        if (new TextEncoder().encode(key).length > 256) throw new Error("quota_exceeded: plugins: storage quota exceeded"); // Ether's fault for it
        const more = size(value) - size(this.store.get(key));
        // Summed only in a test that lowered a limit: no other comes near one.
        if (more > 0 && (this.kvQuotaBytes < KV_QUOTA_BYTES || this.kvQuotaKeys < KV_QUOTA_KEYS)) {
          let bytes = 0;
          for (const held of this.store.values()) bytes += size(held);
          if (bytes + more > this.kvQuotaBytes || this.store.size + (this.store.has(key) ? 0 : 1) > this.kvQuotaKeys) {
            throw new Error("quota_exceeded: plugins: storage quota exceeded");
          }
        }
        this.store.set(key, value);
      },
      delete: (key) => {
        this.fault("kv");
        this.store.delete(key);
      },
      list: (prefix = "") => [...this.store.keys()].filter((k) => k.startsWith(prefix)).sort(),
      // Ether's sums (`storage.kvUsage`): stored sizes plus 256 bytes per key.
      usage: () => {
        let bytes = 0;
        for (const value of this.store.values()) bytes += new TextEncoder().encode(value).length + 256;
        return { bytes, keys: this.store.size, quotaBytes: this.kvQuotaBytes, quotaKeys: this.kvQuotaKeys };
      },
    };

    this.frontend = {
      // **Root-relative, because the real one is.** Ether mints `<adapter mount>/.ether-media/<ticket>`
      // (`/romm/.ether-media/…`, `adapterTicketURL`, v0.4.1-beta.4), and its adapter proxy drops any `Location` that carries a scheme or host
      // (`frontendadapter.copyRedirect`). A mock returning an absolute URL passed every test while
      // the real redirect would have been silently discarded — the same class of mismatch as a
      // stringified page body that only a live install caught.
      streamURL: (itemRef, partOrOptions) => {
        const options = typeof partOrOptions === "object" ? partOrOptions : { partIndex: partOrOptions };
        this.tickets.push({ itemRef, ...options });
        const query = [
          ...(options.partIndex === undefined ? [] : [`part=${options.partIndex}`]),
          ...(options.source === undefined ? [] : [`source=${encodeURIComponent(options.source)}`]),
        ].join("&");
        return { url: `/romm/.ether-media/${encodeURIComponent(itemRef)}${query === "" ? "" : `?${query}`}` };
      },
      quickConnect: {
        initiate: (device) => this.pairing.initiate(device),
        poll: (secret) => this.pairing.poll(secret),
      },
      exchangeCode: (code) => this.pairing.exchangeCode(code),
    };

    this.http = {
      fetch: (request) => this.fetchOnce(request),
      fetchToCache: async (request) => await this.fetchIntoCache(request),
      // Each request answered as `http.fetch` would, in order; one that throws answers
      // `{error}` in its place, as `HTTPFetchMany` does.
      // Through `http.fetch`, so a test that replaces it answers both, as one network would.
      fetchMany: async (requests) => {
        if (requests.length > 64) throw new Error(`invalid_input: http.fetchMany takes at most 64 requests; got ${requests.length}`);
        this.fetchManyCalls += 1;
        const answers: FetchManyAnswer[] = [];
        for (const request of requests) {
          try {
            answers.push(await this.http.fetch(request));
          } catch (caught) {
            answers.push({ error: { code: "fetch_failed", message: caught instanceof Error ? caught.message : String(caught) } });
          }
        }
        return answers;
      },
      hash: (request) => {
        throw new Error(`unavailable: this double does not hash ${request.url}`);
      },
    };

    this.ownFetch = this.http.fetch;

    this.cache = {
      // **The host's own decoding, so a double cannot hide a wrong shape.** The real guest
      // binding stringifies its arguments, so `cache.put` receives either a JSON string or
      // `{body}` / `{bodyBase64}` — never a `Uint8Array`. Accepting raw bytes here let a bug
      // through that stored zero bytes of every blob on a live install, and no test noticed
      // because the double was more forgiving than the host.
      put: (libraryKey, _name, data, options) => {
        this.fault("cache");
        // Ether's `callCachePut`: durable takes no library key, and `fromBlob` takes no data.
        if (options?.durable === true) {
          if (libraryKey !== "" || (options.fromBlob !== undefined && data !== null)) throw new Error("invalid_input: expected (libraryKey, name, data[, {durable, fromBlob}])");
          const bytes = options.fromBlob !== undefined ? this.staged.get(options.fromBlob) : cachePutBytes(data);
          if (bytes === undefined) throw new Error("not_found: staged upload");
          const hash = sha256(bytes);
          // Ether's `DurableStore`: identical bytes are charged once, and a blob that does not fit
          // what is left of the quota is refused (`blobcache.ErrQuotaFull`).
          if (!this.durable.has(hash)) {
            if ((this.statedSizes.get(bytes) ?? bytes.length) > this.durableQuotaBytes - this.durableBytes()) throw new Error("quota_exceeded: plugins: storage quota exceeded");
          }
          this.durable.set(hash, bytes);
          return { blob: `durable:${hash}` };
        }
        this.checkCacheKey(libraryKey);
        return this.putBlob(cachePutBytes(data), libraryKey);
      },
      usage: () => {
        return { bytes: this.durableBytes(), files: this.durable.size, quotaBytes: this.durableQuotaBytes, quotaFiles: this.durableQuotaFiles };
      },
      open: (ref) => {
        const data = this.openBlob(ref);
        if (!data) throw new Error(`host_error: blobcache: blob not found (${ref})`); // Ether's words
        return data;
      },
      read: (ref, range) => {
        checkRange(range, this.readBytes());
        const data = this.openBlob(ref);
        if (!data) throw new Error(`host_error: blobcache: blob not found (${ref})`); // Ether's words
        return data.subarray(range.offset, range.offset + range.length);
      },
      // `CacheStat`: the owned blob's digests, Ether hashing it.
      stat: (ref) => {
        const data = this.openBlob(ref);
        if (!data) throw new Error(`host_error: blobcache: blob not found (${ref})`);
        return { size: data.length, sha256: sha256(data), sha1: sha1(data), md5: md5(data), crc32: crc32(data) };
      },
      // `CacheDelete` → `HostBackends.cacheDelete` → `Namespace.Delete` in every namespace the plugin
      // owns: no reference count, so a served copy of the same bytes goes too.
      delete: (ref) => {
        if (/^durable:[0-9a-f]{64}$/.test(ref)) {
          this.deleted.push(ref);
          this.durable.delete(ref.slice("durable:".length));
          return null;
        }
        if (!/^blob:[0-9a-f]{64}$/.test(ref)) throw new Error("invalid_input: cache reference must be blob:<sha256>");
        this.deleted.push(ref);
        for (const [key, space] of this.spaces) {
          space.delete(ref);
          this.lastOpen.get(key)!.delete(ref);
        }
        return null;
      },
    };

    this.archive = {
      list: (ref) => {
        this.archiveCalls.push("list");
        // **Ether refuses a whole ZIP for one member** past its compression ratio or member size
        // (`host_data.go`, `maxArchiveRatio` 1000). A host here that listed anything let a disc
        // with a near-silent track pass every test and fail live (2026-11-29).
        const data = this.openBlob(ref);
        if (data && data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b) {
          // Each member within `archiveMemberBytes`, all of them within `archiveExpandedBytes`.
          const granted = this.runtime.limits() as PluginRuntimeLimits;
          let total = 0;
          for (const member of zipDirectory(data)) {
            const { compressedSize: packed, uncompressedSize: size } = member;
            if (packed > data.length || size > (granted.archiveMemberBytes ?? Infinity) || (size > 0 && (packed === 0 || size > packed * 1000))) {
              throw new Error("host_error: plugins: ZIP member exceeds size or compression-ratio limit");
            }
            total += size;
            if (total > (granted.archiveExpandedBytes ?? Infinity)) throw new Error("host_error: plugins: ZIP expanded size exceeds limit");
          }
        }
        return this.archiveDirectory(ref);
      },
      open: (ref, member, range) => {
        this.archiveCalls.push("open");
        checkRange(range, this.readBytes());
        const data = this.openBlob(ref);
        if (!data) throw new Error(`host_error: blobcache: blob not found (${ref})`); // Ether's words
        const bytes = zipMemberBytes(data, member);
        return bytes.subarray(range.offset, range.offset + range.length);
      },
      read: (ref: string, reads: ReadonlyArray<{ member: number; offset: number; length: number }>) => {
        this.archiveCalls.push("read");
        if (reads.length === 0) throw new Error("archive.read needs at least one read");
        if (reads.length > 4096) throw new Error(`archive.read takes at most 4096 reads; got ${reads.length}`);
        const requested = reads.reduce((sum, read) => sum + read.length, 0);
        if (requested > this.readBytes()) {
          throw new Error(
            `archive.read requested ${requested} bytes, which is over the ${this.readBytes()}-byte ceiling`,
          );
        }
        const data = this.openBlob(ref);
        if (!data) throw new Error(`host_error: blobcache: blob not found (${ref})`); // Ether's words
        return reads.map(({ member, offset, length }, at) => {
          checkRange({ offset, length }, this.readBytes());
          const bytes = zipMemberBytes(data, member);
          const body = bytes.subarray(offset, offset + length);
          // **`{bodyBase64}`, the envelope the host actually sends.** Answering a `body` byte
          // array made the double more forgiving than Ether: a caller that dereferenced `.body`
          // passed here and threw on a live install, where the fallback then hid it.
          return { index: at, member, size: body.length, bodyBase64: base64Encode(body) };
        });
      },
      /**
       * The real digests of the real member, stored as a real blob.
       *
       * **Computed rather than stubbed**, because the whole point of this call is that the digest
       * is trustworthy: a double returning a fixed sha1 would let a caller "verify" a member it
       * never checked, which is the class of bug the call exists to remove.
       */
      extract: (ref, member, options) => {
        // Where Ether writes it (`resolveExtractTarget`): the key asked for, else the archive's own
        // namespace, else the first kind's.
        const target = options?.libraryKey ?? this.namespaceOf(ref) ?? LIBRARY_KEY;
        this.checkCacheKey(target);
        const data = this.openBlob(ref);
        if (!data) throw new Error(`host_error: blobcache: blob not found (${ref})`); // Ether's words
        const bytes = zipMemberBytes(data, member);
        const stored = `blob:${sha256(bytes)}`;
        this.storeBlob(stored, bytes, target);
        const at = this.archiveDirectory(ref).find((entry) => entry.index === member);
        this.extracted.push({ blobRef: ref, member, name: at?.name ?? options?.name ?? "", libraryKey: target });
        return {
          ref: stored,
          size: bytes.length,
          sha1: sha1(bytes),
          md5: md5(bytes),
          crc32: crc32(bytes),
        };
      },
    };

    this.kinds = {
      upsert: (kind, items) => {
        this.calls.upserts += 1;
        let store = this.itemsByKind.get(kind);
        if (!store) {
          store = new Map();
          this.itemsByKind.set(kind, store);
        }
        let added = 0;
        let updated = 0;
        let unchanged = 0;
        // Ether deduplicates the batch by id, last occurrence winning, before it counts.
        const batch = new Map(items.map((item) => [item.id, item]));
        for (const item of batch.values()) {
          const before = store.get(item.id);
          if (before === undefined) added += 1;
          else if (JSON.stringify(before) === JSON.stringify(item)) unchanged += 1;
          else updated += 1;
          store.set(item.id, item);
        }
        return { accepted: items.length, added, updated, unchanged };
      },
      delete: (kind, externalIds) => {
        this.calls.deletes += 1;
        const store = this.itemsByKind.get(kind);
        for (const id of externalIds) store?.delete(id);
      },
      // Ether's `KindVisible` and `FilterVisibleIDs`: refused without a viewer, at most 500 ids,
      // the answer in the order asked with duplicates dropped, and **only ids the item store
      // holds**: an unpublished id is never visible, whatever the Rules say.
      visible: (kind, ids) => {
        this.calls.visible += 1;
        if (this.refuseVisible !== null) {
          throw new Error(`forbidden: ${this.refuseVisible}`);
        }
        if (ids.length > 500) throw new Error("invalid_input: kinds.visible accepts at most 500 ids per call");
        const store = this.itemsByKind.get(kind);
        const seen = new Set<string>();
        const out: string[] = [];
        for (const id of ids) {
          if (seen.has(id)) continue;
          seen.add(id);
          const item = store?.get(id);
          if (item !== undefined && !(this.rules?.(item) ?? false)) out.push(id);
        }
        return out;
      },
    };
    this.rules = options.rules;

    this.folders = {
      list: () =>
        [...this.folderFiles.entries()].map(([name, f]) => ({
          name,
          path: name,
          dir: false,
          size: f.size,
        })),
      stat: (_root, path) => {
        const file = this.folderFiles.get(path);
        if (!file) throw new Error(`no such file: ${path}`);
        return { name: path, path, dir: false, size: file.size };
      },
      hash: (_root, path) => {
        const file = this.folderFiles.get(path);
        if (!file) throw new Error(`no such file: ${path}`);
        return { size: file.size, modTime: 0, crc32: "00000000", md5: "0".repeat(32), sha1: file.sha1 };
      },
      hashStart: () => ({ id: "job-1" }),
    };

    // An owner who has switched on Build the catalogue: the state almost every test is about. A test
    // of the switch itself replaces `get`.
    this.settings = { get: () => ({}) };
    // Throws for an undeclared or unsaved name, exactly as `host.SecretGet` does, so a caller
    // that assumes a secret exists fails here rather than silently sending an empty header.
    this.secret = {
      get: (name: string) => {
        const value = this.secrets.get(name);
        if (value === undefined) throw new Error(`secret ${name} is not saved`);
        return value;
      },
    };
  }

  /** Durable blobs by SHA-256 (`durable:<sha256>`), never evicted. */
  readonly durable = new Map<string, Uint8Array>();
  /** The owner's durable quota, Ether's default (`blobcache.DurableDefaultBytes`, 1 GiB); a test may lower it. */
  durableQuotaBytes = 1024 * 1024 * 1024;
  /** The owner's limit on durable blobs, Ether's default (`blobcache.DurableDefaultFiles`). */
  durableQuotaFiles = 10_000;
  /** Staged uploads by ref, as Ether's proxy leaves them for one request. */
  readonly staged = new Map<string, Uint8Array>();
  private stagedCount = 0;

  /** The size a staged or durable blob stands for, by its bytes, when a test gave one. */
  private readonly statedSizes = new WeakMap<Uint8Array, number>();

  /** Stage bytes as Ether's upload route does, and return the file entry a request carries. `size` lets a few bytes stand for a large file. */
  stage(bytes: Uint8Array, entry: { field?: string; filename?: string; contentType?: string; size?: number } = {}): StagedFile {
    if (entry.size !== undefined) this.statedSizes.set(bytes, entry.size);
    this.stagedCount += 1;
    const ref = `blob:${sha256(utf8Encode(`staged-${this.stagedCount}`))}`;
    this.staged.set(ref, bytes);
    // Ether hashes while staging (ether#870): the digests are of the bytes, the ref is random.
    return { ref, size: bytes.length, sha256: sha256(bytes), sha1: sha1(bytes), md5: md5(bytes), crc32: crc32(bytes), ...entry };
  }

  private durableBytes(): number {
    let sum = 0;
    for (const kept of this.durable.values()) sum += this.statedSizes.get(kept) ?? kept.length;
    return sum;
  }

  /** Store bytes and return the content-addressed ref Ether would; the library's namespace unless named. */
  putBlob(data: Uint8Array, libraryKey: string = LIBRARY_KEY): string {
    const ref = `blob:${sha256(data)}`;
    this.storeBlob(ref, data, libraryKey);
    return ref;
  }

  /** Refuse a key that names none of the declared kinds, in Ether's words (`cacheWriteCheck`). */
  private checkCacheKey(libraryKey: string): void {
    if (this.cacheKeys !== undefined && !this.cacheKeys.includes(libraryKey)) {
      throw new Error(`__ETHER_FAULT__{"code":"forbidden","message":"plugins: permission denied: cache"}`);
    }
  }

  /**
   * A blob by ref, from whichever namespace holds it, counted as an open the way the host's
   * `Namespace.Open` counts one. Ether's `CacheOpen` searches every namespace the plugin owns.
   */
  private openBlob(ref: string): Uint8Array | undefined {
    // Ether's `CacheOpen`: a durable ref from the durable namespace, a staged upload's before the caches.
    if (ref.startsWith("durable:")) return this.durable.get(ref.slice("durable:".length));
    const staged = this.staged.get(ref);
    if (staged !== undefined) return staged;
    for (const [key, space] of this.spaces) {
      const data = space.get(ref);
      if (data === undefined) continue;
      this.lastOpen.get(key)!.set(ref, ++this.openClock);
      return data;
    }
    return undefined;
  }

  /** The namespace holding `ref`, or undefined. */
  namespaceOf(ref: string): string | undefined {
    for (const [key, space] of this.spaces) if (space.has(ref)) return key;
    return undefined;
  }

  /** Every ref one namespace holds, for a test that asserts where writes went. */
  refsIn(libraryKey: string): string[] {
    return [...(this.spaces.get(libraryKey)?.keys() ?? [])];
  }

  /**
   * Store a blob as `Namespace.Put` does: newest open, then a sweep of **that namespace only** if it
   * is over quota. Each namespace has the whole quota, as each library key does in Ether.
   */
  private storeBlob(ref: string, data: Uint8Array, libraryKey: string = LIBRARY_KEY): void {
    let space = this.spaces.get(libraryKey);
    let opens = this.lastOpen.get(libraryKey);
    if (space === undefined || opens === undefined) {
      space = new Map();
      opens = new Map();
      this.spaces.set(libraryKey, space);
      this.lastOpen.set(libraryKey, opens);
    }
    space.set(ref, data);
    opens.set(ref, ++this.openClock);
    const quota = this.cacheQuotaBytes;
    if (quota === undefined) return;
    let used = 0;
    for (const bytes of space.values()) used += bytes.length;
    const oldestFirst = [...opens.entries()].sort((a, b) => a[1] - b[1]);
    for (const [held] of oldestFirst) {
      if (used <= quota) break;
      used -= space.get(held)?.length ?? 0;
      space.delete(held);
      opens.delete(held);
    }
  }

  /** A blob currently held in any namespace, for a test that wants to inspect one. */
  blob(ref: string): Uint8Array | undefined {
    for (const space of this.spaces.values()) {
      const data = space.get(ref);
      if (data !== undefined) return data;
    }
    return undefined;
  }

  /**
   * Drop cached blobs as the host's cache may when its namespace is over quota, keeping those
   * `keep` accepts. Returns how many were dropped.
   */
  evict(keep: (ref: string) => boolean = () => false): number {
    let dropped = 0;
    for (const [key, space] of this.spaces) {
      for (const ref of [...space.keys()]) {
        if (keep(ref)) continue;
        space.delete(ref);
        this.lastOpen.get(key)!.delete(ref);
        dropped += 1;
      }
    }
    return dropped;
  }

  /** What the item store holds for one kind, as Ether would have it. */
  storedItems(kind: string): KindItemInput[] {
    return [...(this.itemsByKind.get(kind)?.values() ?? [])];
  }

  private fetchOnce(request: HostFetchRequest): HostFetchResponse {
    this.requests.push(request);
    const answer = this.respond?.(request);
    if (answer !== undefined) {
      const timeout = Math.min(request.timeoutMs !== undefined && request.timeoutMs > 0 ? request.timeoutMs : DEFAULT_FETCH_TIMEOUT_MS, MAX_FETCH_TIMEOUT_MS);
      if (answer.takesMs !== undefined && answer.takesMs > timeout) {
        // Go's words for a client timeout, which Ether passes on as the host call's error.
        const verb = (request.method ?? "GET").toUpperCase();
        throw new Error(`${verb.slice(0, 1)}${verb.slice(1).toLowerCase()} "${request.url}": context deadline exceeded (Client.Timeout exceeded while awaiting headers)`);
      }
      const bytes = typeof answer.body === "string" ? new TextEncoder().encode(answer.body) : answer.body;
      return { status: answer.status, headers: answer.headers ?? {}, ...encodeBody(bytes) };
    }
    const resource = this.network[request.url];
    if (!resource) return { status: 404, headers: {}, body: "not found" };
    const range = request.headers?.Range ?? request.headers?.range;
    const contentType = resource.contentType ?? "application/octet-stream";
    if (!range || resource.noRanges) {
      return {
        status: resource.status ?? 200,
        headers: {
          "content-type": contentType,
          "content-length": String(resource.bytes.length),
          "accept-ranges": resource.noRanges ? "none" : "bytes",
          ...(resource.headers ?? {}),
        },
        ...encodeBody(resource.bytes),
      };
    }
    // `N-M`, `N-` (to the end) and `-N` (the last N bytes), as archive.org answers them.
    const parsed = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!parsed || (parsed[1] === "" && parsed[2] === "")) return { status: 400, headers: {}, body: "bad range" };
    const length = resource.bytes.length;
    const start = parsed[1] === "" ? Math.max(0, length - Number(parsed[2])) : Number(parsed[1]);
    const end = parsed[1] === "" || parsed[2] === "" ? length - 1 : Math.min(Number(parsed[2]), length - 1);
    if (start > end) return { status: 416, headers: {}, body: "range not satisfiable" };
    const slice = resource.bytes.subarray(start, end + 1);
    return {
      status: 206,
      headers: {
        "content-type": contentType,
        "content-range": `bytes ${start}-${end}/${resource.bytes.length}`,
        "content-length": String(slice.length),
        "accept-ranges": "bytes",
      },
      ...encodeBody(slice),
    };
  }

  /**
   * `http.fetchToCache` as `HTTPFetchToCache` behaves: non-2xx is an error, not
   * a reported status, and nothing is stored on the way out.
   */
  private async fetchIntoCache(request: FetchCacheRequest): Promise<FetchCacheResult> {
    // Refused before the GET, as `HTTPFetchToCache` checks the key before opening the fetch.
    this.checkCacheKey(request.libraryKey);
    this.cached.push(request);
    let answer = this.respond?.(request);
    // A test that replaces `http.fetch` answers downloads too, as one network would.
    if (answer === undefined && this.network[request.url] === undefined && this.http.fetch !== this.ownFetch) {
      const given = await this.http.fetch({ method: "GET", url: request.url, ...(request.headers === undefined ? {} : { headers: request.headers }) });
      answer = { status: given.status, body: given.body };
    }
    let data: Uint8Array;
    if (answer !== undefined) {
      if (answer.status < 200 || answer.status >= 300) throw new Error(`plugins: fetchToCache HTTP ${answer.status}`);
      data = typeof answer.body === "string" ? new TextEncoder().encode(answer.body) : answer.body;
    } else {
      const resource = this.network[request.url];
      if (!resource) throw new Error(`plugins: fetchToCache HTTP 404 for ${request.url}`);
      const status = resource.status ?? 200;
      if (status < 200 || status >= 300) throw new Error(`plugins: fetchToCache HTTP ${status}`);
      data = resource.bytes;
    }
    // One member of a remote ZIP (ether#1618): matched by its exact stored name, as Go's `zip.File.Name`.
    // A name that is not UTF-8 is raw bytes there, which no JSON string from the guest can spell; here it
    // decodes with U+FFFD, and is never matched either.
    if (request.member !== undefined) {
      const matched = zipDirectory(data).flatMap((record, index) => (record.name === request.member && !record.name.includes("�") ? [index] : []));
      if (matched.length === 0) throw new Error("plugins: ZIP member not found");
      if (matched.length > 1) throw new Error("plugins: ZIP member name matches more than one entry");
      const member = zipMemberBytes(data, matched[0]!);
      return { blob: this.putBlob(member, request.libraryKey), size: member.length, crc32: crc32(member), md5: md5(member), sha1: sha1(member), status: 206 };
    }
    const ref = this.putBlob(data, request.libraryKey);
    return {
      blob: ref,
      size: data.length,
      crc32: crc32(data),
      md5: md5(data),
      sha1: sha1(data),
      status: 200,
    };
  }

  private archiveDirectory(ref: string): ArchiveMember[] {
    const data = this.openBlob(ref);
    if (!data) throw new Error(`host_error: blobcache: blob not found (${ref})`); // Ether's words
    // Flagged as Ether flags them (`omitempty`: a clean member carries neither field).
    const records = zipDirectory(data);
    if (records.some((record) => record.encrypted || ![0, 8, 93].includes(record.method))) throw new Error("host_error: plugins: encrypted or unsupported ZIP member"); // Ether's words
    return records.map((record, index) => {
      const reason = archiveNameRefusal(record.name);
      return {
        index,
        name: record.name,
        size: record.uncompressedSize,
        ...(reason !== "" ? { unsafe: true, unsafeReason: reason } : {}),
      };
    });
  }
}

/** Decode a fetch body the same way the plugin will, for assertions. */
export function bodyBytes(response: HostFetchResponse): Uint8Array {
  if (response.bodyBase64 !== undefined && response.bodyBase64 !== "") {
    return base64Decode(response.bodyBase64);
  }
  return utf8Encode(response.body ?? "");
}
