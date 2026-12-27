// The host surface this plugin uses, and the two implementations behind it.
//
// In Ether the runtime injects a global `ether` object; in tests it is the memory host. Either may
// answer synchronously or not, so every call here is awaited.
//
// The shape is deliberately narrow. This plugin asks for six things and nothing
// else, and three of them do not exist yet — see tickets #474, #476 and #477 in
// docs/upstream/. A missing service must fail loudly at the call site rather
// than silently returning an empty answer, because an empty answer from an
// identity lookup looks exactly like "this file is unknown".

/** Ether's `kv` service: durable, 50 MiB and 10,000 keys per plugin. */
export interface KvService {
  get(key: string): string | null | Promise<string | null>;
  put(key: string, value: string): void | Promise<void>;
  delete(key: string): void | Promise<void>;
  list(prefix?: string): string[] | Promise<string[]>;
  /**
   * What the plugin has stored and its limits (ether#591): the same sums `kvPut` enforces, so
   * `bytes` already includes the 256-byte charge per key.
   */
  usage(): KvUsage | Promise<KvUsage>;
}

/** `kv.usage()`: bytes and keys stored, against the quota (50 MiB and 10,000 keys). */
export interface KvUsage {
  bytes: number;
  keys: number;
  quotaBytes: number;
  quotaKeys: number;
}

export interface HostFetchRequest {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  /** Ether's `http.fetch` reads it as the request's own timeout (`hosted.go`, `TimeoutMS`). */
  timeoutMs?: number;
  /** Hosts this request's credentials may follow a redirect to (ether#688). */
  keepHeadersOnRedirect?: string[];
}

/**
 * Ether's `http.fetch` answer.
 *
 * The runtime sends **text as text** and only base64-encodes a body that is not
 * valid UTF-8 (`internal/plugins/hosted.go`, `FetchResult`), so a DAT arrives in
 * `body` and a ZIP arrives in `bodyBase64`. A caller must therefore check the
 * second field first; a range that splits a multi-byte character comes back as
 * base64 even when the resource is text.
 */
export interface HostFetchResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  bodyBase64?: string;
}

/**
 * `http.hash`: the host streams a URL and returns its digests, without the bytes entering the
 * guest (ether#534). It is the only way to verify a remote file without downloading it inside a
 * viewer call, which is why the resolve ladder uses it as a tier.
 */
export interface HostHashRequest {
  url: string;
  /** Required by the host, which validates it: `sha256`, `sha1` or `md5`. */
  algo: "sha256" | "sha1" | "md5";
  /** Optional. The host rejects a value above its own cap (64 GiB, `RemoteHashMaxBytes`). */
  expectSize?: number;
  /** Request headers (ether#660); kept across a redirect to a trusted host, strict subdomains included (#688). */
  headers?: Record<string, string>;
}

export interface HostHashResponse {
  /**
   * The digest is not ready. The host computes it in the background, deduplicated per URL, and
   * caches the answer, so the next call for the same URL usually returns it.
   */
  pending?: boolean;
  /** How long the host suggests waiting, when `pending`. */
  retryInMs?: number;
  size: number;
  /** Returned regardless of the `algo` asked for: one read produces all three. */
  sha256?: string;
  sha1?: string;
  md5?: string;
}

/** One answer of `http.fetchMany`: an ordinary answer, or the reason that request failed. */
export type FetchManyAnswer = HostFetchResponse | { error: { code: string; message: string } };

export interface HttpService {
  fetch(request: HostFetchRequest): HostFetchResponse | Promise<HostFetchResponse>;
  fetchToCache(request: FetchCacheRequest): FetchCacheResult | Promise<FetchCacheResult>;
  hash(request: HostHashRequest): HostHashResponse | Promise<HostHashResponse>;
  /**
   * Several requests at once, answered in order (ether#703). At most 64 requests, 8 at a time, and
   * Ether runs at most 6 to any one origin for every plugin. A failed request answers
   * `{error: {code, message}}` in its place; the others are ordinary answers.
   */
  fetchMany(
    requests: HostFetchRequest[],
    options?: { concurrency?: number },
  ): FetchManyAnswer[] | Promise<FetchManyAnswer[]>;
}

/** A half-open byte range inside a cached blob or an archive member. */
export interface DataRange {
  offset: number;
  length: number;
}

/**
 * `http.fetchToCache`: download into the host's library blob cache and describe
 * the result, without the bytes entering the guest.
 *
 * `libraryKey` must name one of this plugin's own kinds — `core.PluginLibraryKey`
 * (`pk-<plugin>-<kind>`), not a library id — because the cache namespace follows
 * from it. GET only.
 */
export interface FetchCacheRequest {
  url: string;
  headers?: Record<string, string>;
  libraryKey: string;
  name: string;
  /** Up to the job's deadline from a job or schedule; a viewer path keeps ten minutes (ether#730). */
  timeoutMs?: number;
  /** Continue a partial download with `Range` when the server's validators match (ether#730). */
  resume?: boolean;
  /**
   * Parallel range connections, 1–8, from a job or background call when the server supports ranges
   * (ether#851, since `integration/0323` `63a8a178f`).
   */
  connections?: number;
  /**
   * One member of the remote ZIP at `url`, by its exact stored name, cached alone (ether#1618, since
   * v0.4.2-beta.7; `fetchCacheZIPMember`, `internal/plugins/host_data_zip_fetch.go:116` at v0.4.2):
   * the host reads the directory by range, then only the member's bytes on `connections`, decompresses
   * it and checks its CRC-32. From a job or background call only; the server must answer
   * ranges with a strong validator; the member must be an unencrypted stored, deflated or zstd file whose
   * name no other entry has. The digests are the member's.
   */
  member?: string;
}

/**
 * What the host reports after caching a download.
 *
 * `blob` is `blob:<sha256>` of the stored bytes. The three classic digests come
 * from the same host-side pass, which is the whole point: a plugin can compare a
 * download against a catalogue without ever holding it.
 */
export interface FetchCacheResult {
  blob: string;
  size: number;
  crc32: string;
  md5: string;
  sha1: string;
  status: number;
}

/** One entry of an archive's central directory. */
export interface ArchiveMember {
  index: number;
  name: string;
  size: number;
  /**
   * Set when the member's name is unsafe as a path (`internal/plugins/host_data.go`
   * `ArchiveMember`, `omitempty`). Information only: Ether opens such a member by index (ether#632).
   */
  unsafe?: boolean;
  /** Ether's reason, in its words: `name contains a backslash`, `absolute path`, … */
  unsafeReason?: string;
}

/**
 * Host-side archive reads. ZIP only, and the archive must already be a cached
 * blob — owner-granted folders are not archive inputs.
 *
 * `open` returns at most 1 MiB of the **uncompressed** member. A Deflate member
 * is inflated from the start on every call, so read sequentially in large chunks
 * rather than jumping around.
 */
export interface ArchiveService {
  list(blobRef: string): ArchiveMember[] | Promise<ArchiveMember[]>;
  /**
   * **`unknown`, deliberately, and every caller must pass it through `toBytes`.**
   *
   * The guest prelude answers a data range with `{bodyBase64, size}` — not a `Uint8Array` — so a
   * signature promising bytes was a lie that the compiler enforced at every call site. That cost
   * two bugs: a DAT parsed as empty, and every BIOS in the pack failing to verify while the
   * digests in fact matched. Typing it as bytes is what let the second one ship, because the
   * memory host really does return bytes and only Ether sends the envelope.
   */
  open(blobRef: string, member: number, range: DataRange): unknown;
  /**
   * Read several member ranges in one call (our #552). Up to 4,096 reads per call, returned in request
   * order, whose requested lengths sum to at most {@link RuntimeLimitsService.readBytes}. Asking
   * for more is an **error rather than a truncation**, so the batch has to be sized from the live
   * grant instead of a constant.
   *
   * This is what makes a dump read fast: `archive.open` pays a host crossing, a cache ownership
   * check and a directory lookup per member, and a Hasheous dump is thousands of 37 KiB members.
   */
  read(
    blobRef: string,
    reads: ReadonlyArray<{ member: number; offset: number; length: number }>,
  ): ArchiveReadResult[] | Promise<ArchiveReadResult[]>;
  /**
   * Extract one member into the plugin's own cache and report its digests (our #548).
   *
   * This is the call that makes a
   * SHA-1-only record servable: the guest has no hashing, so before this the only way to check a
   * member was to read it out (1 MiB at a time) and CRC it here — and a record publishing SHA-1
   * with no CRC32 had nothing to check at all.
   *
   * The host streams the member straight into the blob cache, hashing as it writes, so nothing is
   * buffered in guest memory. `ref` is `blob:<sha256>` and `crc32` is `%08x`, matching `cache.put`.
   */
  extract(blobRef: string, member: number, options?: ArchiveExtractOptions): ArchiveExtractResult | Promise<ArchiveExtractResult>;
}

/**
 * One member's bytes from a batch read, in request order.
 *
 * **The plain call's bytes arrive as `bodyBase64`, not as a byte array.** The guest envelope for
 * every host data call is `{bodyBase64, size}` — `archive.open` uses the same one. A typing that
 * said `body: Uint8Array` was a lie, and `toBytes(result.body)` therefore threw for every batch,
 * which the caller caught and treated as "batching unavailable": a dump then read 1,006 ms per
 * member while the fast path looked present. Measured on a live install. `bytes` is set instead
 * when the read went through `__ether_host_binary` ({@link withBinaryReads}).
 */
export interface ArchiveReadResult {
  /** Position in the request, 0-based. */
  index: number;
  /** The member this result belongs to, echoed back. */
  member: number;
  size: number;
  bodyBase64?: string;
  bytes?: Uint8Array;
}

/**
 * The limits this plugin is actually running under.
 *
 * `readBytes` is the one that matters here: it is `clamp(memoryBytes / 4, 8 MiB, 512 MiB)`, so the
 * per-call ceiling for `cache.read`, `archive.open` and `archive.read` follows the granted memory.
 */
export interface RuntimeLimitsService {
  limits(): PluginRuntimeLimits | Promise<PluginRuntimeLimits>;
}

export interface PluginRuntimeLimits {
  memoryBytes?: number;
  deadline?: string;
  unitBudget?: number;
  fetchBytes?: number;
  archiveMemberBytes?: number;
  archiveExpandedBytes?: number;
  archiveMembers?: number;
  /** The most bytes one read call may request: at least 8 MiB (`DataReadBytes`). */
  readBytes?: number;
}

/** Options for `archive.extract`: a name to store it under. */
export interface ArchiveExtractOptions {
  libraryKey?: string;
  name?: string;
}

/** What `archive.extract` reports, in the same shape as `cache.put`. */
export interface ArchiveExtractResult {
  ref: string;
  size: number;
  sha1: string;
  md5: string;
  crc32: string;
}

/** One item as the kind declaration describes it. */
export interface KindItemInput {
  id: string;
  level: string;
  parentId?: string;
  index?: number;
  /**
   * Whether Ether may open this item's bytes (`core.KindItem.Playable`, JSON `playable`).
   *
   * Not optional in Ether's own model: an item that is not playable is a container, and a
   * container with no playable children answers "no playable source" rather than serving bytes.
   */
  playable?: boolean;
  title: string;
  summary?: string;
  year?: number;
  /**
   * Artwork references, stored by Ether in `plugin_item_art`.
   *
   * `core.KindItem.Art` is what the store writes (`internal/pluginitems/store.go`), and a role
   * must be one Ether knows: `poster`, `backdrop`, `thumb` and `logo` are built in, anything else
   * has to be declared in the manifest's `mediaKinds[].art`.
   */
  art?: Array<{ role: string; url: string; width?: number; height?: number }>;
  hints?: unknown;
  fields?: Record<string, unknown>;
}

/**
 * What `kinds.upsert` answers (`internal/plugins/hosted.go`, ether#646): `accepted` counts the
 * items sent; `added`, `updated` and `unchanged` count the deduplicated items that were new,
 * rewritten, or found identical by Ether's content hash and skipped. `upsertCounts` in
 * `intake/publish.ts` is the one reader.
 */
export interface KindUpsertAnswer {
  accepted: number;
  added: number;
  updated: number;
  unchanged: number;
}

/**
 * The plugin's own library items, as Ether stores them.
 *
 * This is the second representation of the catalogue: the adapter answers Grout
 * from the packed index, and these items are what the console browses, what
 * facets count and what owner rules filter.
 */
export interface KindsService {
  /** Upsert by external id. */
  upsert(kind: string, items: KindItemInput[]): KindUpsertAnswer | Promise<KindUpsertAnswer>;
  /** Remove by external id. A missing id is not an error. */
  delete(kind: string, externalIds: string[]): void | Promise<void>;
  /**
   * Which of these external ids the library's Rules and the requesting viewer's limits allow
   * (ether#615; `internal/plugins/host_kinds.go`, `KindVisible`).
   *
   * At most 500 ids a call, or the call fails. The answer keeps the order asked, drops duplicates,
   * and **omits any id Ether's item store does not hold** (`pluginitems.FilterVisibleIDs`), so
   * "absent" means "hidden *or* never published". Only a frontend-adapter call that carries
   * `X-Ether-Viewer` may make it; any other call is refused. ADR-0025 is how the RomM routes use it.
   */
  visible(kind: string, ids: string[]): string[] | Promise<string[]>;
}

/** The per-library blob cache. 2 GiB by default; the only place large bytes go. */
export interface CacheService {
  /**
   * Store bytes and get back a content-addressed ref.
   *
   * **A hosted host answers `{blob: "<ref>"}`, not the bare string**, because every guest call
   * returns a JSON object (`wasm/js.go`: `cache.put` → `result(map[string]any{"blob": ref})`) and
   * nothing unwraps a single-key result. Declaring `string` here was wrong and cost real data:
   * measured on a live install, a LaunchBox platform record held
   * `{"blob":{"blob":"blob:e3b0…"}}` and every later read was handed an object. Callers go
   * through `BlobStore.put`, which normalises this, rather than trusting the shape.
   */
  put(
    libraryKey: string,
    name: string,
    data: Uint8Array | null,
    /**
     * `durable: true` (with `libraryKey` ""): keep the bytes in the plugin's durable namespace, never
     * evicted, and answer `durable:<sha256>`; `fromBlob` promotes a staged upload instead of taking
     * `data` (null). Ether v0.3.23, `permissions.storage: "durable"`; the quota is the owner's, 1 GiB
     * and 10,000 blobs by default (`host_storage.go`, ether#856, #891).
     */
    options?: { durable?: boolean; fromBlob?: string },
  ): string | { blob?: string; ref?: string } | Promise<string | { blob?: string; ref?: string }>;
  open(blobRef: string): Uint8Array | Promise<Uint8Array>;
  /** Bounded read: at most `runtime.limits().readBytes` a call. */
  read(blobRef: string, range: DataRange): Uint8Array | Promise<Uint8Array>;
  /**
   * Remove a blob from every cache namespace this plugin owns, freeing its quota at once
   * (ether#631; the guest prelude's `cache.delete(blobRef)` → `CacheDelete`). Answers `null`; an
   * absent or evicted ref succeeds;
   * refused in a read-only tool context. The host counts no references: a ref is its bytes, so
   * deleting a temporary also deletes a served copy of the same bytes. Callers go through
   * `sources/discard.ts`, which checks the plugin's own records first.
   */
  delete(blobRef: string): void | null | Promise<void | null>;
  /**
   * The digests of a blob the plugin owns, hashed by Ether (ether#870; `host_storage.go` `CacheStat`):
   * lower-case hex, CRC-32 as 8 digits. A cold blob is hashed up to 1 GiB from a job, 256 KiB from a
   * viewer or client call; 10 s a call.
   */
  stat(blobRef: string): CacheStat | Promise<CacheStat>;
  /**
   * What the plugin's durable blobs hold against the owner's quota (ether#891; `host_storage.go`
   * `CacheUsage`, 5 units). `{durable: true}` is the only form; needs the durable permission.
   */
  usage(options: { durable: true }): DurableUsage | Promise<DurableUsage>;
}

/** `cache.stat(ref)`: a blob's size and digests (`blobcache.Stat`). */
export interface CacheStat {
  size: number;
  sha256: string;
  sha1: string;
  md5: string;
  crc32: string;
}

/** `cache.usage({durable: true})`: durable bytes and blobs kept, against the owner's quota. */
export interface DurableUsage {
  bytes: number;
  files: number;
  quotaBytes: number;
  quotaFiles: number;
}

/** A body Ether staged on disk for a declared upload route (`uploadPaths`, Ether v0.3.23, ether#856). */
export interface StagedUpload {
  contentType?: string;
  /** A body that is not multipart. */
  blob?: StagedFile;
  /** Multipart file parts, in order. */
  files?: StagedFile[];
  /** Multipart text fields, every value of each. */
  fields?: Record<string, string[]>;
}

/**
 * One staged body or file: `ref` is readable with `cache.read` until the response, and can be promoted.
 * Ether hashes it while staging (ether#870, `blobcache.copyWithDigests`): lowercase hex digests.
 */
export interface StagedFile {
  ref: string;
  size: number;
  sha256: string;
  sha1: string;
  md5: string;
  crc32: string;
  contentType?: string;
  field?: string;
  filename?: string;
}

/** The options of a `frontend.streamURL` ticket. */
export interface StreamTicketOptions {
  partIndex?: number;
  source?: string;
  wait?: { maxSeconds: number };
}

export interface FrontendService {
  /**
   * Mints a short-lived, viewer-scoped URL for one of this plugin's items. Ether serves the bytes,
   * never us. `partIndex` (ether#576) scopes it to one zero-based part of a multi-part item, which
   * otherwise streams as all its parts joined in order.
   *
   * A bare part index, or `{partIndex?, source?}` (v0.3.17, #661): `source` mints a source-scoped
   * ticket, whose open passes `KindResolveRequest.Source` to `/resolve` and opens only the source with
   * that id, leaving the item's cached choices alone (`OpenKindPartSource`).
   *
   * `wait: {maxSeconds}` (ether#887, `integration/0324` `de9c35575`) is for a download: the media
   * route holds the request, sending nothing, until the item opens or the wait runs out, where a
   * ticket without it answers 503 after 18 s. Positive whole seconds, capped by Ether at 1800; at
   * most four held requests per plugin, and one past that opens the ordinary way.
   */
  streamURL(itemRef: string, partOrOptions?: number | StreamTicketOptions): { url: string } | Promise<{ url: string }>;
  /**
   * Ether's Quick Connect for this adapter (v0.4.0, ether#1371; contract, "Device pairing on a token
   * adapter"). Callable only on a pairing path, once a request; a signed-in person approves the code.
   */
  quickConnect: {
    initiate(device: PairingDevice): PairingRequest | Promise<PairingRequest>;
    poll(secret: string): PairingPoll | Promise<PairingPoll>;
  };
  /** A one-time code made on Connect apps, for a token; an unknown, used or expired code throws. */
  exchangeCode(code: string): { token: string } | Promise<{ token: string }>;
}

/** What `frontend.quickConnect.initiate` is told about the device: `deviceId` 1 to 256 characters. */
export interface PairingDevice {
  deviceId: string;
  deviceName?: string;
  client?: string;
  version?: string;
}

/** A Quick Connect request: the code a person approves, and the secret the device polls with. */
export interface PairingRequest {
  code: string;
  secret: string;
  expiresAt: string;
}

export type PairingPoll = { status: "pending" } | { status: "expired" } | { status: "approved"; token: string };

export interface FolderEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  mtime?: string;
}

export interface FolderHash {
  size: number;
  modTime: number;
  crc32: string;
  md5: string;
  sha1: string;
}

/** Ether's folder services. */
export interface FoldersService {
  list(root: string, path?: string): FolderEntry[] | Promise<FolderEntry[]>;
  stat(root: string, path: string): FolderEntry | Promise<FolderEntry>;
  hash(root: string, path: string): FolderHash | Promise<FolderHash>;
  hashStart(root: string, path: string): { id: string } | Promise<{ id: string }>;
}

export interface Host {
  kv: KvService;
  frontend: FrontendService;
  http: HttpService;
  cache: CacheService;
  archive: ArchiveService;
  /** Present because the plugin declares a content kind. */
  kinds: KindsService;
  secret?: { get(name: string): string | Promise<string> };
  /** Absent in a runtime that has no folder services. */
  folders?: FoldersService;
  settings?: { get(): Record<string, unknown> | Promise<Record<string, unknown>> };
  /**
   * The grant this plugin is running under, including `readBytes`: asking for more than it is an
   * error on `archive.read` and a silent short read on `cache.read`.
   */
  runtime: RuntimeLimitsService;
  /**
   * The operator's own source backends: indexer search and debrid cache checks.
   *
   * In the guest prelude on every host, so its **presence proves nothing** — the call is what
   * enforces `permissions.sources`, and a plugin without it gets a denial at `resolve`, not a
   * missing service. Typed as `unknown`-returning because Ether serialises
   * `core.SourceCandidate` straight through and the plugin only reads a few fields.
   */
  sources?: {
    resolve(query: {
      kind: "debrid_check" | "indexer_search" | "debrid_acquire" | "debrid" | "indexers";
      query?: string;
      infoHash?: string;
      infoHashes?: string[];
      magnet?: string;
      category?: string;
    }): unknown;
  };
  /**
   * The owner's language model (ether#669). Allowed in jobs; refused on every viewer and adapter path except a declared search route
   * (`permissions.ai: "complete+search"`, ether#702). See `docs/upstream/contract.md`, ADR-0036 and
   * ADR-0038.
   */
  ai?: {
    complete(request: AiRequest): AiAnswer | Promise<AiAnswer>;
  };
}

/** `ai.complete`'s request (`host_ai.go`, `AICompleteRequest`). */
export interface AiRequest {
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  schema?: unknown;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  /** The viewer's query, on a declared search route (`permissions.ai: "complete+search"`, ether#702). */
  searchQuery?: string;
}

/** `ai.complete`'s answer: the reply text, and the validated JSON when a schema was given. */
export interface AiAnswer {
  text: string;
  json?: unknown;
}

/**
 * Thrown when the plugin needs a host service the runtime does not provide.
 *
 * Distinct from a plain Error so a route can answer 503 with the ticket number
 * instead of pretending the item does not exist.
 */
export class HostServiceMissing extends Error {
  readonly service: string;
  readonly requirement: string;

  constructor(service: string, requirement: string, detail: string) {
    super(`${service} is not available (needs ${requirement}): ${detail}`);
    this.name = "HostServiceMissing";
    this.service = service;
    this.requirement = requirement;
  }
}

type GlobalWithEther = typeof globalThis & { ether?: Host };

/** True when running inside Ether, hosted or over the tunnel. */
export function hasEtherHost(): boolean {
  return typeof (globalThis as GlobalWithEther).ether !== "undefined";
}

/**
 * The runtime host.
 *
 * Cast rather than wrapped: the global is the runtime's object, and copying it
 * into a local shape would drop service properties Ether adds later.
 */
export function etherHost(): Host {
  const raw = (globalThis as GlobalWithEther).ether;
  if (!raw) {
    throw new Error(
      "no host: this module is running outside Ether. Use MemoryHost for tests and the dev server.",
    );
  }
  return withBinaryReads(withKvListFixed(raw), (globalThis as unknown as { __ether_host_binary: BinaryCrossing }).__ether_host_binary);
}

/** `__ether_host_binary` (`internal/plugins/wasm/js.go`): a host call answered with an `ArrayBuffer`. */
export type BinaryCrossing = (name: string, argsJson: string) => unknown;

/**
 * `cache.read`, `archive.open` and `archive.read` through `__ether_host_binary`, which every
 * hosted runtime has.
 *
 * **Bytes, not base64 in JSON.** A plain host call answers a data range as `{bodyBase64, size}`
 * in a JSON string, a third larger than the bytes, which the guest then parses and decodes; the
 * binary crossing hands back an `ArrayBuffer` decoded in Go (`newJSArrayBuffer`). For a batch it
 * answers `{metaJson, buffer}`: one contiguous buffer plus a few hundred bytes of offsets, so the
 * guest slices rather than decodes. Measured on a live install: 200 ms a member through the JSON
 * envelope, and Ether's own note for this path is "785x faster member reads".
 *
 * An answer of another shape is an error, not a reason to try the plain call. A fault from the
 * crossing carries Ether's `__ETHER_FAULT__` message as the plain call's does, with its `code`.
 */
export function withBinaryReads(host: Host, binary: BinaryCrossing): Host {
  const call = (name: string, args: unknown[]): unknown => {
    try {
      return binary(name, JSON.stringify(args));
    } catch (caught) {
      throw withFaultCode(caught);
    }
  };
  const buffer = (name: string, args: unknown[]): Uint8Array => {
    const answer = call(name, args);
    if (!(answer instanceof ArrayBuffer)) throw new Error(`${name} through __ether_host_binary answered no ArrayBuffer`);
    return new Uint8Array(answer);
  };
  return {
    ...host,
    cache: {
      ...host.cache,
      read: async (blobRef: string, range: DataRange) => buffer("cache.read", [blobRef, range]),
    },
    archive: {
      ...host.archive,
      open: async (blobRef: string, member: number, range: DataRange) => buffer("archive.open", [blobRef, member, range]),
      read: async (blobRef: string, reads: ReadonlyArray<{ member: number; offset: number; length: number }>) => {
        const packed = call("archive.read", [blobRef, reads]) as { metaJson?: unknown; buffer?: unknown } | null;
        if (typeof packed?.metaJson !== "string" || !(packed.buffer instanceof ArrayBuffer)) {
          throw new Error("archive.read through __ether_host_binary answered no {metaJson, buffer}");
        }
        const whole = packed.buffer;
        const meta = JSON.parse(packed.metaJson) as Array<{ index: number; member: number; size: number; offset: number }>;
        return meta.map((row) => ({
          index: row.index,
          member: row.member,
          size: row.size,
          bytes: new Uint8Array(whole, row.offset, row.size),
        }));
      },
    },
  };
}

/** The `code` the plain call's prelude reads from an `__ETHER_FAULT__` message, on an error that has none. */
function withFaultCode(caught: unknown): unknown {
  if (!(caught instanceof Error)) return caught;
  const at = caught.message.indexOf("__ETHER_FAULT__");
  if (at >= 0 && (caught as { code?: unknown }).code === undefined) {
    try {
      const fault = JSON.parse(caught.message.slice(at + "__ETHER_FAULT__".length)) as { code?: unknown; Code?: unknown };
      (caught as { code?: unknown }).code = fault.code ?? fault.Code;
    } catch {
      // Not a fault envelope after all: the error goes on as it is.
    }
  }
  return caught;
}

/**
 * `kv.list` returns `null` when nothing matches, and the TypeScript shape says `string[]`.
 *
 * Ether's side is a Go `[]string` that is nil when the prefix matches nothing, and a nil slice
 * marshals to JSON `null` rather than `[]`. Every caller here treats the answer as an array, so the
 * result is `cannot read property 'length' of null` — measured on a real install, on the first page
 * load of a plugin with no data yet, which is exactly the fresh state a page is opened in.
 *
 * Fixed once at the boundary rather than in each caller: a wrapper object that passes every other
 * service through untouched, because copying the host into a local shape would drop services Ether
 * adds later.
 */
function withKvListFixed(host: Host): Host {
  const kv = host.kv;
  if (!kv) return host;
  return {
    ...host,
    kv: {
      ...kv,
      list: async (prefix: string) => (await kv.list(prefix)) ?? [],
    },
  } as Host;
}

/**
 * How long one Ether write may queue before failing: `writeGateWait` in `internal/store/write_gate.go`
 * (v0.3.16), matching SQLite's `busy_timeout(10000)`. An attempt is only worth starting with this much
 * of the call left, because that is how long it can block before it fails again.
 */
export const HOST_WRITE_WAIT_MS = 10_000;

/** Pauses before each retry of a write Ether refused as locked; their count is the retry limit. */
export const LOCKED_RETRY_DELAYS_MS: readonly number[] = [250, 1_000, 3_000];

/**
 * Whether a host call failed because another writer held Ether's database, so the same write may
 * succeed when retried.
 *
 * Ether's own test (`store.IsWriteContention`) is the message: `database is locked` from SQLite or
 * from the write gate (`database is locked (waited 10s for this process's other writer)`), or
 * `SQLITE_BUSY`. Through the guest it arrives as a `host_error` fault carrying that message. A
 * `timeout` fault is the call's own deadline and is not retried.
 */
export function isWriteContention(caught: unknown): boolean {
  const message = caught instanceof Error ? caught.message : String(caught);
  return /database is locked|SQLITE_BUSY/.test(message);
}

/**
 * Wait without a timer: the guest has no `setTimeout`, so a pause is a loop on the clock. Governance
 * charges wall time (one unit per 100 µs), so this costs what an idle wait would.
 */
export function spinWait(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // Nothing to do but let the writer that holds Ether's database finish.
  }
}

export interface WriteRetryPolicy {
  /** `Date.now()` at which this call's deadline falls. */
  deadlineAt: number;
  /** False on a viewer path, which never waits on a retry: its budget is shorter than one attempt. */
  retry: boolean;
  now?: () => number;
  sleep?: (ms: number) => void | Promise<void>;
}

/**
 * The host with its plugin-storage writes — `kv.put`, `kv.delete` and `cache.put` — retried when
 * Ether refuses them as locked. **The one place that retries**: `dispatch` wraps every call's host
 * here, so no caller carries its own loop.
 *
 * Measured live on v0.3.16 (ADR-0027): while a large `kinds.upsert` held Ether's writer for minutes,
 * plugin `kv.put` calls failed with `database is locked` after their 10 s wait, which failed the
 * Build and the prepare jobs with HTTP 500. A short backoff and another attempt usually lands after
 * the holder commits.
 *
 * **Bounded by the call's deadline.** A retry starts only when the pause plus a whole attempt's
 * possible wait ({@link HOST_WRITE_WAIT_MS}) still fits before `deadlineAt`, so a write never makes
 * a call overrun. A viewer path (`retry: false`) fails at once, as it did before: its budget (5 s at
 * most) is shorter than one attempt can block.
 */
export function withWriteRetry(host: Host, policy: WriteRetryPolicy): Host {
  const now = policy.now ?? (() => Date.now());
  const sleep = policy.sleep ?? spinWait;
  const retried = async <T>(write: () => T | Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await write();
      } catch (caught) {
        const delay = LOCKED_RETRY_DELAYS_MS[attempt];
        if (
          !policy.retry ||
          delay === undefined ||
          !isWriteContention(caught) ||
          policy.deadlineAt - now() < delay + HOST_WRITE_WAIT_MS
        ) {
          throw caught;
        }
        await sleep(delay);
      }
    }
  };
  const kv = host.kv;
  const cache = host.cache;
  // A host with no KV is reported as such by the routes that need it (`catalogueInUse`), not here.
  if (!kv) return host;
  return {
    ...host,
    kv: {
      ...kv,
      put: (key: string, value: string) => retried(() => kv.put(key, value)),
      delete: (key: string) => retried(() => kv.delete(key)),
    },
    ...(cache === undefined
      ? {}
      : {
          cache: {
            ...cache,
            // Every argument passed on: the fourth is `{durable, fromBlob}`, and dropping it stored a
            // save as an evictable cache blob.
            put: (libraryKey: string, name: string, data: Uint8Array | null, options?: { durable?: boolean; fromBlob?: string }) =>
              retried(() => (options === undefined ? cache.put(libraryKey, name, data) : cache.put(libraryKey, name, data, options))),
          },
        }),
  } as Host;
}

/**
 * The in-memory host lives in `testing/memory-host.ts`, not here.
 *
 * It has to compute MD5, SHA-1 and CRC32 to answer `fetchToCache`, so it imports
 * `node:crypto` and `node:zlib`. This module is reachable from the guest entry
 * point, where neither exists; keeping them apart is what stops a guest import
 * from resolving a built-in it cannot have.
 */
