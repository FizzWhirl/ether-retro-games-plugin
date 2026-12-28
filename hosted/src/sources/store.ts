// The index: bulk in the blob cache, pointers and ids in KV (ADR-0024).
//
// A hosted plugin has no filesystem, so `providers/dat.py`'s SQLite index has no equivalent. What
// replaces it, per platform:
//
//   blob (cache.put, one per platform)   the packed SHA-1 and CRC32 tables, the roster, the ids in
//                                        game order, the packed game shards and the title search
//                                        lines, as one ASCII-first text blob read by range
//   idx:v1:<slug>:meta                   JSON: label, counts, provenance, the blob's ref, where
//                                        each section starts, and the fences that say which range
//                                        of a table to read for a hash
//   idx:v1:<slug>:lost                   present when the blob was found evicted: re-import it
//   idx:v1:taken                         every platform's ids, one base64 Uint32 run each
//   idx:v1:meta                          JSON: which platforms are present, and when built
//
// **Why the bulk left KV.** Ether gives a plugin 50 MiB of KV (`store.go`, `KVQuotaBytes`), shared
// with saves. The previous layout kept everything here, and an offline import of all 73 sources
// wrote 116.9 MiB: the store filled around the 43rd platform, and a live install stopped importing
// at 50.0 MiB. The blob cache is a separate 2 GiB per library. It can evict, so a blob that cannot
// be read marks its platform lost, and maintenance re-imports it (`probe`, `lost`).
//
// **A lookup reads one range, not a table.** Each table is sorted and cut into chunks of
// `FENCE_ENTRIES`; the meta holds the first four bytes of each chunk (a fence). A hash picks its
// chunk by binary search over the fences, and one `cache.read` fetches it: 14 KiB of SHA-1 table or
// 6 KiB of CRC32, where the old layout read and decoded the whole table.
//
// **An older layout is not read.** A meta without a `blob` (the KV-sharded layout before this one)
// counts as no platform at all, so maintenance imports it again (`INGEST_FORMAT` had already made
// every such platform re-import).

import { metadataAliases, type MetadataBlob } from "./catalogue-metadata.ts";
import { base64Decode, base64Encode, toBytes, utf8Decode, utf8Length } from "./bytes.ts";
import { normaliseRef } from "./blob.ts";
import { packGames, unpackGameAt, unpackGames, unpackGamesAt } from "./games-codec.ts";
import type { Host, KvService } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { RememberedUpTo } from "../remembered.ts";
import type { ReleaseKind } from "./release-kinds.ts";
import { CRC32_ENTRY_BYTES, SHA1_ENTRY_BYTES, PackedIndex } from "../packed.ts";
import { currentIds } from "./former-ids.ts";

export const INDEX_VERSION = 1;
export const KEY_PREFIX = `idx:v${INDEX_VERSION}`;
/** The layout `writePlatform` writes: everything bulky in one cache blob. */
export const INDEX_LAYOUT = 2;

/**
 * Table entries per fence: one fence names the first key of every this-many entries.
 *
 * **A multiple of three**, so every chunk of every table is a whole number of base64 groups: the
 * tables are base64-encoded once, whole, and any chunk boundary is then also a boundary of four
 * characters, so a range read decodes on its own. 384 SHA-1 entries are 10,752 bytes, 14,336
 * characters; 384 CRC32 entries 4,608 bytes, 6,144 characters.
 */
export const FENCE_ENTRIES = 384;

/**
 * Games per packed shard in the blob.
 *
 * KV's 2,000 was set by the key count; a blob has no keys, so a shard is now sized for the read
 * that answers one game: decoding a 2,000-game shard cost ~85 ms in QuickJS, a 256-game one an
 * eighth of that. A page of games reads consecutive shards as one range.
 */
export const BLOB_GAMES_PER_SHARD = 256;

/**
 * The most KV the index may hold, every platform's meta, the id record and the index record
 * together, each key charged its 256 bytes as Ether charges it.
 *
 * Ether's quota is 50 MiB per plugin, shared with save and state records, devices, dump cursors and
 * the set indexes. A full catalogue of 73 platforms measured 1.08 MiB under this layout (ADR-0024),
 * so 8 MiB is seven times what it needs and leaves 42 MiB to everything else. An import that would
 * cross it fails with {@link IndexBudgetExceeded} before it deletes or writes anything.
 */
export const INDEX_KV_BUDGET_BYTES = 8 * 1024 * 1024;

/** Ether's per-key charge (`store.go`): every key costs this much on top of its value. */
export const KV_KEY_CHARGE = 256;

/** An import refused because the index would hold more KV than {@link INDEX_KV_BUDGET_BYTES}. */
export class IndexBudgetExceeded extends Error {
  constructor(slug: string, projected: number, budget: number) {
    super(
      `${slug}: the index would hold ${(projected / 1048576).toFixed(2)} MiB of KV, over its ` +
        `${(budget / 1048576).toFixed(0)} MiB budget; nothing was written`,
    );
    this.name = "IndexBudgetExceeded";
  }
}

export interface StoredPart {
  /** Name on disk, which is what a client lists. */
  rom: string;
  size: number | null;
  sha1: string;
  crc32: string;
  region: string;
  revision: string;
  /**
   * The DAT's own quality marker for this dump: `verified`, `good`, `baddump`, `nodump`, or "".
   *
   * **Parsed since the first DAT reader and discarded until now.** ADR-0012 specified "a preferred
   * status (verified/good over unverified)" as a tie-break and the code never implemented it, so a
   * baddump could win over a verified copy of the same region. Optional, because only some DATs
   * declare a status.
   */
  status?: string;
  /** Other trusted sources' SHA-1s for this file (`DatRecord.altSha1`): a copy matching one verifies. */
  altSha1?: string[];
}

export interface StoredGame {
  /** Derived at ingest by `sources/ids.ts` and stored, so a page need not. */
  id: number;
  title: string;
  parts: StoredPart[];
  /**
   * The set the DAT filed this under, when it published one.
   *
   * Present for MAME softlists and absent for No-Intro/Redump. 1G1R groups on this when it is
   * there, because it is what the DAT itself decided rather than what a title parser guessed.
   * Optional, because only some DATs publish a parent.
   */
  cloneOf?: string;
  /** The set's own name in the DAT, so a parent can be matched to the clones naming it. */
  setName?: string;
  /**
   * The group's quality marker, taken from its first part — which is the file a client is served.
   *
   * Ranking reads this rather than walking `parts`, so a candidate needs no knowledge of the
   * multi-part shape. A group whose parts disagree keeps the first part's status, because that is
   * the file the resolver would hand over.
   */
  status?: string;
  /**
   * The kind of release the game is beyond a plain game (`release-kinds.ts`); absent for a plain game.
   * Every kind is stored, and the owner's choice of kinds acts when a platform is published (ADR-0076).
   */
  kind?: ReleaseKind;
}

/** `[offset, length]` in bytes of the blob. */
export type Span = [number, number];

/**
 * Where everything of one platform lives in its blob.
 *
 * Every section but `search` is base64 or packed shards, which are ASCII, so their character and
 * byte offsets agree; `search` is last, so its byte length is the only one that needed counting.
 */
export interface BlobLayout {
  /** `blob:<sha256>` of the stored text. */
  ref: string;
  /** The blob's size in bytes. */
  bytes: number;
  sha: Span;
  crc: Span;
  /** Uint32 big-endian: the first record of each game, then the record count. */
  roster: Span;
  /** Uint32 little-endian: each game's id, in game order. The truth `taken` is repaired from. */
  ids: Span;
  /** One span per packed shard of {@link gamesPerShard} games. */
  games: Span[];
  gamesPerShard: number;
  /** `<id>\t<lowercase title>` per game, in game order. */
  search: Span;
  shaEntries: number;
  crcEntries: number;
  /**
   * Base64 of big-endian Uint32s: the first four key bytes of each table chunk, and the first
   * record of every {@link FENCE_ENTRIES}-th game.
   */
  fences: { sha: string; crc: string; roster: string };
}

export interface PlatformMeta {
  slug: string;
  label: string;
  games: number;
  records: number;
  /** Always 0: the KV shards of the layout before the blob one, kept in the record's shape. */
  shaShards: number;
  crcShards: number;
  /** Game sections in the blob. */
  gameShards: number;
  /** Always empty: the ids are in `idx:v1:taken` and the blob. */
  idBuckets: number[];
  /** Where this platform's data came from, for the NOTICE and for debugging. */
  source: { url: string; authority: string; license: string; header: string; signature?: string; prebuilt?: string };
  builtAt: string;
  /** Records the DAT marked as bad dumps. Stored, never served. */
  rejected: number;
  /**
   * The games whose every file only En-ROMs lists (ADR-0091), by id: a publish leaves them out while no
   * archive.org account is saved, since nothing else could download them. Absent when there are none.
   */
  accountOnly?: number[];
  /**
   * Built without the platform's En-ROMs fan translations because no archive.org account could read
   * them: the platform is imported again once one is saved (`reimportWork`). Absent otherwise.
   */
  withoutEnRoms?: true;
  /** The import format that built this platform (`INGEST_FORMAT`); absent counts as 0, so it is re-imported. */
  format?: number;
  /** `INDEX_LAYOUT`. */
  layout?: number;
  blob: BlobLayout;
  /**
   * The platform's metadata file (`catalogue-metadata.ts`), adopted with the index from the built
   * catalogue; absent for a platform the install imported itself.
   */
  metadata?: MetadataBlob;
}

export interface IndexMeta {
  version: number;
  builtAt: string;
  platforms: Record<
    string,
    {
      games: number;
      records: number;
      builtAt: string;
      /** KV bytes of this platform's meta key, the key charge included: what the budget counts. */
      kv?: number;
    }
  >;
}

/**
 * Every platform's ids, in one KV value (`idx:v1:taken`).
 *
 * **What an import reserves against, in one read** (ADR-0022's global ids). Each platform's ids
 * are base64 of a little-endian `Uint32Array` in game order, so position is the game's index and
 * `indexOf` (native) finds an id. Reserving decodes the other platforms' runs, joins them and sorts
 * once, natively: no per-id JavaScript, where the bucket walk it replaces parsed every other
 * platform's JSON (100–310 ms per import in QuickJS, 15.5 s over a full catalogue).
 *
 * Each entry names the revision (`builtAt`) it came from. The platform's own blob holds the same
 * run, so `reconcile` repairs an entry another import's write overwrote.
 */
export interface TakenIds {
  version: number;
  platforms: Record<string, { builtAt: string; ids: string }>;
}

/** The ids an import may not issue: membership only, by binary search over one sorted run. */
export interface HeldIds {
  readonly size: number;
  has(id: number): boolean;
}

function metaName(slug: string): string {
  return `${KEY_PREFIX}:${slug}:meta`;
}

/** Present when this platform's blob was found missing; the next maintenance re-imports it. */
export function lostName(slug: string): string {
  return `${KEY_PREFIX}:${slug}:lost`;
}

export const TAKEN_KEY = `${KEY_PREFIX}:taken`;
const INDEX_KEY = `${KEY_PREFIX}:meta`;

function u32(bytes: Uint8Array): Uint32Array {
  if (bytes.byteLength % 4 !== 0) throw new Error(`roster is ${bytes.byteLength} bytes, not a multiple of 4`);
  const out = new Uint32Array(bytes.byteLength / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < out.length; i += 1) out[i] = view.getUint32(i * 4, false);
  return out;
}

function bytesOfU32(values: Uint32Array): Uint8Array {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i += 1) view.setUint32(i * 4, values[i]!, false);
  return out;
}

/** Whether this runtime's typed arrays are little-endian (WebAssembly and every Node host are). */
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Ids as little-endian bytes: a view of the array's own buffer where the runtime is little-endian. */
export function idBytes(ids: readonly number[] | Uint32Array): Uint8Array {
  const values = ids instanceof Uint32Array ? ids : Uint32Array.from(ids);
  if (LITTLE_ENDIAN) return new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i += 1) view.setUint32(i * 4, values[i]!, true);
  return out;
}

/** Little-endian id bytes as a `Uint32Array`, without a per-id loop where the runtime is little-endian. */
export function idsOfBytes(bytes: Uint8Array): Uint32Array {
  if (bytes.byteLength % 4 !== 0) throw new Error(`an id run is ${bytes.byteLength} bytes, not a multiple of 4`);
  if (LITTLE_ENDIAN) {
    const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
    return new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 4);
  }
  const out = new Uint32Array(bytes.byteLength / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < out.length; i += 1) out[i] = view.getUint32(i * 4, true);
  return out;
}

/** A sorted run of ids, answering membership by binary search. */
class SortedIds implements HeldIds {
  private readonly ids: Uint32Array;

  constructor(ids: Uint32Array) {
    this.ids = ids;
  }

  get size(): number {
    return this.ids.length;
  }

  has(id: number): boolean {
    const ids = this.ids;
    let low = 0;
    let high = ids.length - 1;
    while (low <= high) {
      const mid = (low + high) >>> 1;
      const value = ids[mid]!;
      if (value === id) return true;
      if (value < id) low = mid + 1;
      else high = mid - 1;
    }
    return false;
  }
}

/** Several runs joined and sorted natively. */
function sortedUnion(runs: readonly Uint32Array[], extra: readonly number[] = []): Uint32Array {
  let total = extra.length;
  for (const run of runs) total += run.length;
  const all = new Uint32Array(total);
  let at = 0;
  for (const run of runs) {
    all.set(run, at);
    at += run.length;
  }
  for (const id of extra) all[at++] = id;
  // `TypedArray.prototype.sort` with no comparator sorts numerically, natively.
  return all.sort();
}

/** The first four bytes of every `FENCE_ENTRIES`-th entry, as base64. */
function fencesOf(table: Uint8Array, entryBytes: number): string {
  const entries = table.byteLength / entryBytes;
  const chunks = Math.ceil(entries / FENCE_ENTRIES);
  const out = new Uint8Array(chunks * 4);
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    const from = chunk * FENCE_ENTRIES * entryBytes;
    out.set(table.subarray(from, from + 4), chunk * 4);
  }
  return base64Encode(out);
}

/** Characters of base64 one chunk of a table takes. */
function chunkChars(entryBytes: number): number {
  return ((FENCE_ENTRIES * entryBytes) / 3) * 4;
}

/** The last index whose value is `<= value`, or -1. */
function lastAtMost(values: Uint32Array, value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (values[mid]! <= value) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

/** The first index whose value is `>= value`. */
function firstAtLeast(values: Uint32Array, value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (values[mid]! < value) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** What a lookup found: one game, and the part inside it that matched. */
export interface HashHit {
  slug: string;
  gameId: number;
  part: StoredPart;
}

/** The host services the index reads and writes blobs through. */
export type IndexBlobHost = Pick<Host, "cache" | "runtime">;

/**
 * Files a game gained after its import (ADR-0060): tracks its cue sheet names that the checksum dump
 * files under another release, taken from the disc's own archive in a trusted set. Kept apart from
 * the platform's blob, by game id, so a re-import (which rebuilds the blob from the same dump) does
 * not lose them. One KV key a platform, holding only the games completed.
 */
export interface AddedPart {
  rom: string;
  size: number;
  sha1: string;
  crc32: string;
}

export function addedKey(slug: string): string {
  return `added:v1:${slug}`;
}

export async function readAdded(kv: KvService, slug: string): Promise<Record<string, AddedPart[]>> {
  try {
    const raw = await Promise.resolve(kv.get(addedKey(slug)));
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, AddedPart[]>) : {};
  } catch {
    return {};
  }
}

/** Record a game's added files, replacing any it had; an empty list removes the game's entry. */
export async function writeAdded(kv: KvService, slug: string, gameId: number, parts: readonly AddedPart[]): Promise<void> {
  const all = await readAdded(kv, slug);
  if (parts.length === 0) delete all[String(gameId)];
  else all[String(gameId)] = [...parts];
  if (Object.keys(all).length === 0) await Promise.resolve(kv.delete(addedKey(slug)));
  else await Promise.resolve(kv.put(addedKey(slug), JSON.stringify(all)));
}

/** A game with its added files after its own, skipping any name it already holds. */
export function withAddedParts(game: StoredGame, added: readonly AddedPart[] | undefined): StoredGame {
  if (added === undefined || added.length === 0) return game;
  const have = new Set(game.parts.map((part) => part.rom.toLowerCase()));
  const first = game.parts[0];
  const extra = added
    .filter((part) => !have.has(part.rom.toLowerCase()))
    .map((part) => ({ rom: part.rom, size: part.size, sha1: part.sha1, crc32: part.crc32, region: first?.region ?? "", revision: first?.revision ?? "" }));
  return extra.length === 0 ? game : { ...game, parts: [...game.parts, ...extra] };
}

export class IndexStore {
  private readonly kv: KvService;
  private readonly host: IndexBlobHost;
  private readCeiling: number | null = null;
  /** Decoded fences, by blob ref and kind: a few KiB each, and every lookup needs them. */
  private readonly fences = new Map<string, Uint32Array>();
  /** The id record as read by this instance, dropped whenever it writes one. */
  private takenCache: TakenIds | null = null;

  // The KV keys say `sha`/`crc` to stay short; `PackedIndex` names its kinds
  // `sha1`/`crc32`. Mapping in one place keeps a table from being read with the
  // wrong comparator, which fails loudly but only after a wasted fetch.
  private static readonly KIND: Record<"sha" | "crc", "sha1" | "crc32"> = {
    sha: "sha1",
    crc: "crc32",
  };

  /** `host` is where the blobs go: `cache.put` and `cache.read`. */
  constructor(kv: KvService, host: IndexBlobHost) {
    this.kv = kv;
    this.host = host;
  }

  private async get(key: string): Promise<string | null> {
    return Promise.resolve(this.kv.get(key));
  }

  /** These games with the files they gained after import (`added:v1:`): one KV read a call. */
  private async withAdded<T extends StoredGame | null>(slug: string, games: T[]): Promise<T[]> {
    // @full-only
    if (games.length === 0) return games;
    const added = await readAdded(this.kv, slug);
    if (Object.keys(added).length === 0) return games;
    return games.map((game) => (game === null ? game : (withAddedParts(game, added[String(game.id)]) as T)));
    // @end-full
    // @marketplace return games.map((game) => game === null ? game : { ...game, parts: game.parts.filter((part) => !/\.rap$/i.test(part.rom)) });
  }

  private async put(key: string, value: string): Promise<void> {
    await Promise.resolve(this.kv.put(key, value));
  }

  async meta(): Promise<IndexMeta> {
    const raw = await this.get(INDEX_KEY);
    if (!raw) return { version: INDEX_VERSION, builtAt: "", platforms: {} };
    return JSON.parse(raw) as IndexMeta;
  }

  /** A platform's record, or null when there is none or it is not in the blob layout (see the top). */
  async platform(slug: string): Promise<PlatformMeta | null> {
    const raw = await this.get(metaName(slug));
    if (!raw) return null;
    const meta = JSON.parse(raw) as Partial<PlatformMeta>;
    return meta.blob === undefined ? null : (meta as PlatformMeta);
  }

  /** The id record; an absent or unreadable one is empty, and `reconcile` refills it. */
  async taken(): Promise<TakenIds> {
    if (this.takenCache !== null) return this.takenCache;
    const raw = await this.get(TAKEN_KEY);
    // The same stored value as an earlier call in this instance: the record parsed from it. Nothing
    // modifies a parsed record (a write builds a new one), so sharing it is safe.
    if (raw && takenMemo !== null && takenMemo.raw === raw) {
      this.takenCache = takenMemo.taken;
      return takenMemo.taken;
    }
    let taken: TakenIds = { version: 1, platforms: {} };
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as TakenIds;
        if (parsed && typeof parsed.platforms === "object" && parsed.platforms !== null) {
          taken = parsed;
          takenMemo = { raw, taken };
        }
      } catch {
        // A record that will not parse is rebuilt from the platforms' own blobs by `reconcile`.
      }
    }
    this.takenCache = taken;
    return taken;
  }

  private async writeTaken(taken: TakenIds): Promise<void> {
    await this.put(TAKEN_KEY, JSON.stringify(taken));
    this.takenCache = null;
  }

  // ------------------------------------------------------------------------------------------
  // Blob reads
  // ------------------------------------------------------------------------------------------

  private async ceiling(): Promise<number> {
    if (this.readCeiling !== null) return this.readCeiling;
    const reported = (await this.host.runtime.limits()).readBytes;
    if (typeof reported !== "number" || !Number.isFinite(reported) || reported <= 0) {
      throw new Error(`runtime.limits() reported no read ceiling (readBytes: ${JSON.stringify(reported)})`);
    }
    this.readCeiling = reported;
    return reported;
  }

  /**
   * `length` bytes of `slug`'s blob from `offset`, or null when the cache no longer has them.
   *
   * **A short or failed read is an eviction.** The ref is content-addressed and the span came from
   * the write, so the bytes are either all there or the blob is gone; the platform is marked lost
   * and maintenance imports it again. A caller treats null as "this platform cannot answer".
   */
  private async readSpan(slug: string, layout: BlobLayout, offset: number, length: number): Promise<Uint8Array | null> {
    if (length <= 0) return new Uint8Array(0);
    const cache = this.host.cache;
    const ceiling = await this.ceiling();
    const parts: Uint8Array[] = [];
    let done = 0;
    try {
      while (done < length) {
        const want = Math.min(ceiling, length - done);
        const part = toBytes(await cache.read(layout.ref, { offset: offset + done, length: want }));
        if (part.length !== want) throw new Error(`read ${part.length} of ${want} bytes`);
        parts.push(part);
        done += want;
      }
    } catch (caught) {
      // Only a blob that cannot hand over its first byte either is gone; a read that failed for
      // another reason (a deadline, a busy host) answers "not found" this time and marks nothing.
      let gone = true;
      try {
        gone = toBytes(await cache.read(layout.ref, { offset: 0, length: 1 })).length !== 1;
      } catch {
        gone = true;
      }
      if (gone) await this.markLost(slug, layout.ref, caught instanceof Error ? caught.message : String(caught));
      return null;
    }
    if (parts.length === 1) return parts[0]!;
    const out = new Uint8Array(length);
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  private async readText(slug: string, layout: BlobLayout, span: Span): Promise<string | null> {
    const bytes = await this.readSpan(slug, layout, span[0], span[1]);
    return bytes === null ? null : utf8Decode(bytes);
  }

  /** Bytes of a base64 section, `from` and `to` in characters of the section and multiples of four. */
  private async readBase64(slug: string, layout: BlobLayout, span: Span, from: number, to: number): Promise<Uint8Array | null> {
    const end = Math.min(to, span[1]);
    if (end <= from) return new Uint8Array(0);
    const text = await this.readText(slug, layout, [span[0] + from, end - from]);
    return text === null ? null : base64Decode(text);
  }

  private fenceValues(layout: BlobLayout, kind: "sha" | "crc" | "roster"): Uint32Array {
    const key = `${layout.ref}:${kind}`;
    const held = this.fences.get(key);
    if (held !== undefined) return held;
    const values = u32(base64Decode(layout.fences[kind]));
    if (this.fences.size >= 64) this.fences.clear();
    this.fences.set(key, values);
    return values;
  }

  /**
   * The chunk of a table that would hold `keyHex`, as a `PackedIndex`, or null when no chunk can.
   *
   * Fences are the first four key bytes of each chunk. Keys sharing those four bytes can straddle a
   * fence, so the range runs from the last chunk starting strictly below the key's prefix to the
   * first starting strictly above it: one chunk nearly always, two at a boundary.
   */
  private async chunkFor(slug: string, layout: BlobLayout, kind: "sha" | "crc", keyHex: string): Promise<PackedIndex | null> {
    const entries = kind === "sha" ? layout.shaEntries : layout.crcEntries;
    if (entries === 0) return null;
    const prefix = Number.parseInt(keyHex.slice(0, 8), 16);
    if (!Number.isFinite(prefix)) return null;
    const fences = this.fenceValues(layout, kind);
    const below = firstAtLeast(fences, prefix);
    const above = lastAtMost(fences, prefix) + 1;
    if (above === 0) return null; // smaller than the first key
    const start = Math.max(0, below - 1);
    const chars = chunkChars(kind === "sha" ? SHA1_ENTRY_BYTES : CRC32_ENTRY_BYTES);
    const span = kind === "sha" ? layout.sha : layout.crc;
    const bytes = await this.readBase64(slug, layout, span, start * chars, above * chars);
    if (bytes === null) return null;
    return new PackedIndex(bytes, IndexStore.KIND[kind]);
  }

  /** Which game owns record `recordId`, and that game's first record, from one roster range. */
  private async recordGame(slug: string, layout: BlobLayout, games: number, recordId: number): Promise<{ gameId: number; first: number } | null> {
    if (games === 0) return null;
    const fences = this.fenceValues(layout, "roster");
    const chunk = lastAtMost(fences, recordId);
    if (chunk < 0) return null;
    // A chunk's own boundaries, and the next game's first record: 8 characters more is 6 bytes,
    // which holds it and keeps the read a whole number of base64 groups.
    const chars = chunkChars(4);
    const bytes = await this.readBase64(slug, layout, layout.roster, chunk * chars, (chunk + 1) * chars + 8);
    if (bytes === null) return null;
    const usable = bytes.subarray(0, bytes.byteLength - (bytes.byteLength % 4));
    const local = u32(usable);
    const index = lastAtMost(local, recordId);
    if (index < 0 || index + 1 >= local.length) return null;
    if (recordId >= local[index + 1]!) return null;
    const gameId = chunk * FENCE_ENTRIES + index;
    if (gameId >= games) return null;
    return { gameId, first: local[index]! };
  }

  /** Games `from` (inclusive) to `to` (exclusive) of a blob platform, reading consecutive shards as one range. */
  private async blobGames(slug: string, layout: BlobLayout, from: number, to: number): Promise<StoredGame[] | null> {
    const per = layout.gamesPerShard;
    const first = Math.floor(from / per);
    const last = Math.min(layout.games.length - 1, Math.floor((to - 1) / per));
    if (to <= from || first > last) return [];
    const start = layout.games[first]![0];
    const end = layout.games[last]![0] + layout.games[last]![1];
    const text = await this.readText(slug, layout, [start, end - start]);
    if (text === null) return null;
    if (to - from === 1) {
      // One game, the lookup by id and every search result: decode it alone (`unpackGameAt`).
      const one = unpackGameAt(text, from - first * per);
      return one === null ? [] : await this.withAdded(slug, [one]);
    }
    const out: StoredGame[] = [];
    for (let shard = first; shard <= last; shard += 1) {
      const span = layout.games[shard]!;
      const games = unpackGames(text.slice(span[0] - start, span[0] - start + span[1]));
      const base = shard * per;
      for (let i = Math.max(0, from - base); i < games.length && base + i < to; i += 1) out.push(games[i]!);
    }
    return await this.withAdded(slug, out);
  }

  /** One platform's ids in game order: its entry in `taken`, else its blob's own run. */
  private async idRun(slug: string, meta: PlatformMeta): Promise<Uint32Array | null> {
    const entry = (await this.taken()).platforms[slug];
    if (entry !== undefined && entry.builtAt === meta.builtAt) return idsOfBytes(base64Decode(entry.ids));
    const bytes = await this.readBase64(slug, meta.blob, meta.blob.ids, 0, meta.blob.ids[1]);
    return bytes === null ? null : idsOfBytes(bytes);
  }

  // ------------------------------------------------------------------------------------------
  // Eviction
  // ------------------------------------------------------------------------------------------

  private async markLost(slug: string, ref: string, why: string): Promise<void> {
    try {
      await this.put(lostName(slug), JSON.stringify({ at: new Date().toISOString(), ref, why: why.slice(0, 200) }));
    } catch {
      // Marking is advice to maintenance; a read that cannot write it still answers "not found".
    }
  }

  /** Whether this platform's blob was found missing since it was last imported. */
  async lost(slug: string): Promise<boolean> {
    return (await this.get(lostName(slug))) !== null;
  }

  /**
   * Read one byte of the platform's blob, and of its metadata file where it has one: true when they
   * are there, false (and marked lost) when not.
   *
   * Maintenance probes every platform each tick. That is how an eviction is noticed before a
   * player meets it, and the read itself renews the blob's place in the cache's least-recently-
   * opened order, so the index is never the oldest thing there (ADR-0024).
   */
  async probe(slug: string, known?: PlatformMeta | null): Promise<boolean> {
    const meta = known === undefined ? await this.platform(slug) : known;
    if (meta === null) return true;
    if (meta.blob.bytes !== 0 && (await this.readSpan(slug, meta.blob, 0, 1)) === null) return false;
    // The metadata file was adopted with the index, so the two are lost together: adopting again
    // brings back both (`prebuilt.ts`).
    if (meta.metadata !== undefined && meta.metadata.bytes > 0) {
      return (await this.readSpan(slug, { ...meta.blob, ref: meta.metadata.ref }, 0, 1)) !== null;
    }
    return true;
  }

  // ------------------------------------------------------------------------------------------
  // Writes
  // ------------------------------------------------------------------------------------------

  /**
   * Write one platform, replacing whatever was there.
   *
   * Called once per platform per ingest, so a re-ingest of one source does not touch the others.
   * The bulk goes to one cache blob; the meta that names it is written **after** it, so a crash
   * mid-write leaves the previous revision in force. The index and id records follow.
   */
  async writePlatform(
    meta: Omit<PlatformMeta, "shaShards" | "crcShards" | "gameShards" | "builtAt" | "idBuckets" | "blob" | "layout">,
    shaTable: Uint8Array,
    crcTable: Uint8Array,
    games: StoredGame[],
    ids: number[],
  ): Promise<PlatformMeta> {
    const cache = this.host.cache;
    if (shaTable.byteLength % SHA1_ENTRY_BYTES !== 0 || crcTable.byteLength % CRC32_ENTRY_BYTES !== 0) {
      throw new Error(`${meta.slug}: a packed table is not a whole number of entries`);
    }

    // ---- the blob, ASCII sections first ----
    const pieces: string[] = [];
    let at = 0;
    const ascii = (text: string): Span => {
      const span: Span = [at, text.length];
      pieces.push(text);
      at += text.length;
      return span;
    };
    const sha = ascii(base64Encode(shaTable));
    const crc = ascii(base64Encode(crcTable));
    const boundaries = new Uint32Array(games.length + 1);
    let record = 0;
    for (let i = 0; i < games.length; i += 1) {
      boundaries[i] = record;
      record += games[i]!.parts.length;
    }
    boundaries[games.length] = record;
    const roster = ascii(base64Encode(bytesOfU32(boundaries)));
    const idText = IndexStore.idText(ids);
    const idSpan = ascii(idText);
    const gameSpans: Span[] = [];
    for (let from = 0; from < games.length; from += BLOB_GAMES_PER_SHARD) {
      // Packed, not JSON: the shards were 300 bytes a game and 74.8% of the whole index.
      gameSpans.push(ascii(packGames(games.slice(from, from + BLOB_GAMES_PER_SHARD))));
    }
    const lines: string[] = [];
    // A set's short name follows its title, so a search by the name a client shows (`pbobblen.zip`) finds it.
    for (const game of games) lines.push(`${game.id}\t${game.title.toLowerCase()}${(game.setName ?? "") === "" ? "" : SET_NAME_MARK + game.setName!.toLowerCase()}`);
    const search = lines.join("\n");
    const searchSpan: Span = [at, utf8Length(search)];
    pieces.push(search);
    const total = at + searchSpan[1];

    const rosterFence = new Uint32Array(Math.ceil(games.length / FENCE_ENTRIES));
    for (let chunk = 0; chunk < rosterFence.length; chunk += 1) rosterFence[chunk] = boundaries[chunk * FENCE_ENTRIES]!;

    const layout: BlobLayout = {
      // Replaced by the real ref once stored; the same length, so the budget below is exact.
      ref: `blob:${"0".repeat(64)}`,
      bytes: total,
      sha,
      crc,
      roster,
      ids: idSpan,
      games: gameSpans,
      gamesPerShard: BLOB_GAMES_PER_SHARD,
      search: searchSpan,
      shaEntries: shaTable.byteLength / SHA1_ENTRY_BYTES,
      crcEntries: crcTable.byteLength / CRC32_ENTRY_BYTES,
      fences: {
        sha: fencesOf(shaTable, SHA1_ENTRY_BYTES),
        crc: fencesOf(crcTable, CRC32_ENTRY_BYTES),
        roster: base64Encode(bytesOfU32(rosterFence)),
      },
    };
    const complete: PlatformMeta = {
      ...meta,
      layout: INDEX_LAYOUT,
      shaShards: 0,
      crcShards: 0,
      gameShards: gameSpans.length,
      idBuckets: [],
      blob: layout,
      builtAt: await this.nextRevision(meta.slug),
    };

    await this.commit(complete, idText, async () => {
      const stored = await Promise.resolve(cache.put(LIBRARY_KEY, `index-${meta.slug}.txt`, pieces.join("") as unknown as Uint8Array));
      layout.ref = normaliseRef(stored);
    });
    return complete;
  }

  /**
   * The time, always later than this platform's last write. `builtAt` is how readers tell one write from
   * the next, and an import that moves off a clashing id writes twice, which can be within a millisecond:
   * stamped alike, the first write's ids went on being served.
   */
  private async nextRevision(slug: string): Promise<string> {
    const last = Date.parse((await this.platform(slug))?.builtAt ?? "");
    return new Date(Number.isNaN(last) ? Date.now() : Math.max(Date.now(), last + 1)).toISOString();
  }

  /**
   * A platform built elsewhere, from its meta and its id list (`IndexStore.idText`), whose blob is
   * already in the cache under `meta.blob.ref`: the built catalogue an install downloads (ADR-0076).
   * Written exactly as `writePlatform` writes its own.
   */
  async adoptPlatform(meta: PlatformMeta, idText: string): Promise<PlatformMeta> {
    await this.commit(meta, idText, async () => undefined);
    return meta;
  }

  /** A platform's id list as its meta and `idx:v1:taken` hold it. */
  static idText(ids: readonly number[]): string {
    return base64Encode(idBytes(ids));
  }

  /**
   * The KV records of a platform whose blob `store` puts in the cache: the budget checked first, then
   * the blob, the meta, the shared index, the ids. `complete.blob.ref` is final once `store` returns.
   */
  private async commit(complete: PlatformMeta, idText: string, store: () => Promise<void>): Promise<void> {
    const meta = complete;
    // ---- the KV budget, checked before anything is deleted or written ----
    const index = await this.meta();
    this.takenCache = null;
    const taken = await this.taken();
    const nextTaken: TakenIds = {
      version: 1,
      platforms: { ...taken.platforms, [meta.slug]: { builtAt: complete.builtAt, ids: idText } },
    };
    const metaText = JSON.stringify(complete);
    const metaBytes = utf8Length(metaText) + KV_KEY_CHARGE;
    const takenText = JSON.stringify(nextTaken);
    index.version = INDEX_VERSION;
    index.builtAt = complete.builtAt;
    index.platforms[meta.slug] = {
      games: complete.games,
      records: complete.records,
      builtAt: complete.builtAt,
      kv: metaBytes,
    };
    const indexText = JSON.stringify(index);
    let projected = metaBytes + utf8Length(takenText) + KV_KEY_CHARGE + utf8Length(indexText) + KV_KEY_CHARGE;
    for (const [slug, entry] of Object.entries(index.platforms)) {
      if (slug !== meta.slug) projected += entry.kv ?? 0;
    }
    if (projected > INDEX_KV_BUDGET_BYTES) throw new IndexBudgetExceeded(meta.slug, projected, INDEX_KV_BUDGET_BYTES);

    await store();
    const finalMeta = JSON.stringify(complete);
    await this.put(metaName(meta.slug), finalMeta);
    index.platforms[meta.slug]!.kv = utf8Length(finalMeta) + KV_KEY_CHARGE;
    await this.put(INDEX_KEY, JSON.stringify(index));
    await this.writeTaken(nextTaken);
    await Promise.resolve(this.kv.delete(lostName(meta.slug)));
  }

  // ------------------------------------------------------------------------------------------
  // Reads
  // ------------------------------------------------------------------------------------------

  /** One game by its position in the platform. */
  async game(slug: string, gameId: number): Promise<StoredGame | null> {
    const meta = await this.platform(slug);
    if (meta === null) return null;
    if (gameId < 0 || gameId >= meta.games) return null;
    return (await this.blobGames(slug, meta.blob, gameId, gameId + 1))?.[0] ?? null;
  }

  /** One game by its id, in the platform that holds it. */
  async gameById(slug: string, id: number): Promise<StoredGame | null> {
    const meta = await this.platform(slug);
    if (meta === null) return null;
    const run = await this.idRun(slug, meta);
    const index = run === null ? -1 : run.indexOf(id);
    return index < 0 ? null : this.game(slug, index);
  }

  /**
   * {@link gameById} for several ids of one platform, answered in the same order, `null` for an id
   * the platform does not hold.
   *
   * What a page of search results calls. Each shard is read and walked once for every game it holds
   * on the page — titles that match one needle sit together in a platform's order — where a lookup
   * per id read and decoded a shard per game, and read the megabyte id record to place each one.
   */
  async gamesByIds(slug: string, ids: readonly number[]): Promise<Array<StoredGame | null>> {
    const meta = await this.platform(slug);
    if (meta === null) return ids.map(() => null);
    const run = await this.blobRun(slug, meta, meta.blob);
    return await this.gamesAtPositions(slug, ids.map((id) => (run === null ? -1 : run.indexOf(id))), meta);
  }

  /**
   * The games at these positions of the platform's index (its game order), null for one out of range.
   * Each shard holding one is read once, and only the games asked for are decoded.
   */
  async gamesAtPositions(slug: string, positions: readonly number[], known?: PlatformMeta): Promise<Array<StoredGame | null>> {
    const meta = known ?? (await this.platform(slug));
    if (meta === null) return positions.map(() => null);
    const layout = meta.blob;
    const per = layout.gamesPerShard;
    const byShard = new Map<number, number[]>();
    for (const position of positions) {
      if (position < 0 || position >= meta.games) continue;
      const shard = Math.floor(position / per);
      const held = byShard.get(shard);
      if (held === undefined) byShard.set(shard, [position - shard * per]);
      else held.push(position - shard * per);
    }
    const found = new Map<number, StoredGame>();
    for (const [shard, within] of byShard) {
      const span = layout.games[shard];
      if (span === undefined) continue;
      const text = await this.readText(slug, layout, span);
      if (text === null) continue;
      for (const [index, game] of unpackGamesAt(text, within)) found.set(shard * per + index, game);
    }
    return await this.withAdded(slug, positions.map((position) => found.get(position) ?? null));
  }

  /**
   * A blob platform's ids in game order, from the blob's own id section, remembered by where it is.
   *
   * The same run `idRun` answers when the id record holds this revision (both are written from one
   * import), without reading that record: it is a megabyte for every platform, 100 ms of guest
   * time to read, where one platform's section is a few kilobytes and is content-addressed, so it
   * can be held for as long as the instance lives.
   */
  private async blobRun(slug: string, meta: PlatformMeta, layout: BlobLayout): Promise<Uint32Array | null> {
    const key = `${layout.ref}:${layout.ids[0]}:${layout.ids[1]}`;
    const held = runMemo.get(key);
    if (held !== undefined) return held;
    const bytes = await this.readBase64(slug, layout, layout.ids, 0, layout.ids[1]);
    if (bytes === null) return this.idRun(slug, meta);
    const run = idsOfBytes(bytes);
    runMemo.set(key, run);
    if (runMemo.size > RUN_MEMO_ENTRIES) runMemo.delete(runMemo.keys().next().value!);
    return run;
  }

  async games(slug: string, offset: number, limit: number): Promise<StoredGame[]> {
    const meta = await this.platform(slug);
    if (meta === null) return [];
    const end = Math.min(meta.games, offset + limit);
    return (await this.blobGames(slug, meta.blob, Math.max(0, offset), end)) ?? [];
  }

  /**
   * Find the game that owns a hash.
   *
   * Platforms are asked in turn and the first hit wins. A SHA-1 collision across
   * two platforms would be a genuine collision — the same bytes in a Game Boy and
   * a NES set are the same bytes — so returning the first is correct rather than
   * arbitrary.
   */
  async bySha1(sha1: string, slugs?: string[]): Promise<HashHit | null> {
    const key = sha1.toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(key)) return null;
    return this.find(key, (table) => table.get(key), "sha", slugs);
  }

  /**
   * The id of the game on one platform holding a file with this CRC-32, its size unchecked.
   *
   * **For grouping, never identity**: two files can share a CRC-32, and `byCrc32` refuses to answer
   * without a size for that reason. A franchise list (`scripts/catalogue-franchises.ts`, read by the catalogue build) names a game by its
   * CRC-32 alone, and putting a game in the wrong series costs a wrong shelf, not a wrong file.
   */
  async gameIdOfCrc32(slug: string, crc32: string, ids?: readonly number[]): Promise<number | null> {
    const key = crc32.toLowerCase();
    if (!/^[0-9a-f]{8}$/.test(key)) return null;
    const meta = await this.platform(slug);
    if (meta === null) return null;
    const chunk = await this.chunkFor(slug, meta.blob, "crc", key);
    const hit = chunk === null ? null : chunk.getByCrc32(key);
    if (!hit) return null;
    const owner = await this.recordGame(slug, meta.blob, meta.games, hit.recordId);
    if (owner === null) return null;
    const order = ids ?? (await this.ids(slug));
    return order[owner.gameId] ?? null;
  }

  async byCrc32(crc32: string, size: number | undefined, slugs?: string[]): Promise<HashHit | null> {
    // A CRC32 with no size is evidence, not identity: two different files can
    // share one, and this endpoint claims identity. The Python identity rules
    // make the same call (`providers/identity.py`).
    if (size === undefined) return null;
    const key = crc32.toLowerCase();
    if (!/^[0-9a-f]{8}$/.test(key)) return null;
    return this.find(key, (table) => {
      const hit = table.getByCrc32(key);
      if (!hit) return null;
      // A mismatch means it is not this file. An unknown size cannot corroborate
      // anything, so it is not identity either.
      if (hit.size === null || hit.size !== size) return null;
      return hit;
    }, "crc", slugs);
  }

  private async find(
    key: string,
    lookup: (table: PackedIndex) => { recordId: number } | null,
    kind: "sha" | "crc",
    slugs?: string[],
  ): Promise<HashHit | null> {
    const candidates = slugs ?? Object.keys((await this.meta()).platforms);
    for (const slug of candidates) {
      const meta = await this.platform(slug);
      if (meta === null) continue;
      const chunk = await this.chunkFor(slug, meta.blob, kind, key);
      const hit = chunk === null ? null : lookup(chunk);
      if (!hit) continue;
      const owner = await this.recordGame(slug, meta.blob, meta.games, hit.recordId);
      if (owner === null) continue;
      const game = (await this.blobGames(slug, meta.blob, owner.gameId, owner.gameId + 1))?.[0];
      const part = game?.parts[hit.recordId - owner.first];
      if (!part) continue;
      return { slug, gameId: owner.gameId, part };
    }
    return null;
  }

  /**
   * Every game id this platform owns, in game order.
   *
   * The question is only ever "which ids exist", so it never decodes a game: it reads the
   * platform's own run ({@link blobRun}), and the id record only where that cannot be read.
   */
  async ids(slug: string): Promise<number[]> {
    const meta = await this.platform(slug);
    if (!meta) return [];
    const run = await this.blobRun(slug, meta, meta.blob);
    return run === null ? [] : Array.from(run);
  }

  /**
   * Every id held by a platform other than `slug`: what an ingest of `slug` may not issue.
   *
   * One read of `idx:v1:taken`, every other platform's run decoded and sorted natively, and
   * membership by binary search.
   */
  async idsHeldElsewhere(slug: string): Promise<HeldIds> {
    this.takenCache = null;
    const runs = await this.everyRun(slug);
    return new SortedIds(sortedUnion([...runs.values()], []));
  }

  /**
   * The platforms other than `slug` holding any of `ids`: who an adopted platform would clash with.
   */
  async holdersOf(slug: string, ids: readonly number[]): Promise<string[]> {
    this.takenCache = null;
    const wanted = new Set(ids);
    const holders: string[] = [];
    for (const [other, run] of await this.everyRun(slug)) {
      if (run.some((id) => wanted.has(id))) holders.push(other);
    }
    return holders.sort();
  }

  /**
   * Every platform's id run but `skip`'s.
   *
   * **The id record is a cache of the platforms' own runs, checked by revision.** A run is taken
   * from `idx:v1:taken` when its `builtAt` is the one the index names for that platform; otherwise
   * (two imports' writes crossed, and the record holds another revision or none) it is read from
   * the platform's own blob. A consistent record costs one read; an inconsistent one costs a range
   * read per platform it disagrees about, and never a wrong answer.
   */
  private async everyRun(skip: string | null): Promise<Map<string, Uint32Array>> {
    const index = await this.meta();
    const runs = await this.indexedRuns(skip, index);
    // A platform the index record lost but the id record kept: still holding its ids.
    for (const [slug, held] of Object.entries((await this.taken()).platforms)) {
      if (slug !== skip && !runs.has(slug) && !(slug in index.platforms)) runs.set(slug, idsOfBytes(base64Decode(held.ids)));
    }
    return runs;
  }

  /** {@link everyRun} for the platforms the index names: the id record is read only for one not in {@link decodedRuns}. */
  private async indexedRuns(skip: string | null, known?: IndexMeta): Promise<Map<string, Uint32Array>> {
    const index = known ?? (await this.meta());
    const runs = new Map<string, Uint32Array>();
    for (const [slug, entry] of Object.entries(index.platforms)) {
      if (slug === skip) continue;
      const revision = `${entry.builtAt}:${entry.games}:${entry.records}:${entry.kv ?? ""}`;
      const decoded = decodedRuns.get(slug);
      if (decoded?.revision === revision) {
        runs.set(slug, decoded.run);
        continue;
      }
      const held = (await this.taken()).platforms[slug];
      const meta = held?.builtAt === entry.builtAt ? null : await this.platform(slug);
      const own = meta === null ? null : await this.idRun(slug, meta);
      const run = own ?? (held === undefined ? null : idsOfBytes(base64Decode(held.ids)));
      if (run === null) continue;
      runs.set(slug, run);
      // Kept only when it is the run of the revision the index names, not one an unread blob left standing.
      if ((own === null ? held?.builtAt : meta?.builtAt) === entry.builtAt) decodedRuns.set(slug, { revision, run });
    }
    return runs;
  }

  /**
   * Every game whose title contains `needle`, as ids, in index order.
   *
   * Returns `null` when the platform is not in the index, so the caller can fall back to the slower
   * walk rather than report that a title is absent. Given `words` (`searchWords`), every game whose
   * title holds each of them, in any order.
   */
  async matches(slug: string, needle: string, words?: readonly string[]): Promise<number[] | null> {
    const meta = await this.platform(slug);
    if (meta === null) return null;
    let raw: string | null;
    const wanted = words?.join("\u0000") ?? needle.toLowerCase();
    const scan = (text: string): number[] => (words === undefined ? scanLines(text, wanted) : scanWords(text, words));
    {
      // A client pages through one search, so the same needle comes back for the same text: the
      // ids are kept with the text they were found in, which cannot change under them.
      // **Other names too** (ADR-0036, from the platform's metadata file): a game found only by an alias comes after
      // the title matches. The key holds the file's blob, so new aliases are a new key, not a stale hit.
      const aliases = wanted === "" ? null : await metadataAliases(this.host as unknown as Host, meta.metadata);
      const key = `${searchKey(meta.blob)}\u0000${aliases?.ref ?? ""}\u0000${wanted}`;
      const found = foundMemo.get(key);
      if (found !== undefined) return [...found];
      raw = await this.searchText(slug, meta.blob);
      if (raw === null) return [];
      if (wanted !== "" && !wanted.includes("\n")) {
        const ids = scan(raw);
        if (aliases !== null) {
          const seen = new Set(ids);
          for (const id of scan(aliases.text)) {
            if (seen.has(id)) continue;
            seen.add(id);
            ids.push(id);
          }
        }
        rememberFound(key, ids);
        return [...ids];
      }
    }
    if (wanted !== "" && !wanted.includes("\n")) return scanLines(raw, wanted);
    const out: number[] = [];
    for (const line of raw.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab <= 0) continue;
      if (!line.slice(tab + 1).includes(wanted)) continue;
      const id = Number.parseInt(line.slice(0, tab), 10);
      if (Number.isSafeInteger(id) && id > 0) out.push(id);
    }
    return out;
  }

  /**
   * Every game's id and lower-case title from the platform's search lines, or null when they cannot
   * be read. What the smart lists need, without decoding a game:
   * loading every game of a 58,761-game platform took 55 s in one call, measured.
   */
  async searchTitles(slug: string): Promise<Array<{ id: number; title: string }> | null> {
    const meta = await this.platform(slug);
    if (meta === null) return null;
    const raw = await this.searchText(slug, meta.blob);
    if (raw === null) return null;
    const out: Array<{ id: number; title: string }> = [];
    for (const line of raw.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab <= 0) continue;
      const id = Number.parseInt(line.slice(0, tab), 10);
      const mark = line.indexOf(SET_NAME_MARK, tab);
      if (Number.isSafeInteger(id) && id > 0) out.push({ id, title: line.slice(tab + 1, mark < 0 ? undefined : mark) });
    }
    return out;
  }

  /**
   * A blob platform's search lines, remembered by the bytes they were read from.
   *
   * **The blob is content-addressed and the span came from its write**, so the same ref and span
   * are the same text for ever: holding it can never answer stale. A global search reads every
   * platform's lines, 13 MB on a live library, and the read and decode were 1.3 s of every search.
   */
  private async searchText(slug: string, layout: BlobLayout): Promise<string | null> {
    const key = searchKey(layout);
    const held = searchMemo.get(key);
    if (held !== undefined) return held;
    const text = await this.readText(slug, layout, layout.search);
    if (text !== null) searchMemo.set(key, text, text.length);
    return text;
  }

  /** Where a game id lives, when the index knows it or the id it has now. */
  async locate(id: number): Promise<{ slug: string; gameId: number } | null> {
    const found = await this.locateExactly(id);
    if (found !== null) return found;
    const now = (await currentIds(this.kv)).of(id);
    return now === id ? null : await this.locateExactly(now);
  }

  private async locateExactly(id: number): Promise<{ slug: string; gameId: number } | null> {
    // Each platform's run in game order, searched natively. The id record itself, for a platform only it
    // names, is read when no indexed one has the id.
    for (const runs of [this.indexedRuns, this.everyRun]) {
      for (const [slug, run] of await runs.call(this, null)) {
        const gameId = run.indexOf(id);
        if (gameId >= 0) return { slug, gameId };
      }
    }
    return null;
  }

  /**
   * Make the shared records agree with each platform's own, and return the platforms found.
   *
   * **Two imports can finish together (ADR-0022).** `writePlatform` ends by reading the shared index
   * and id records, adding its platform and writing them back; KV has no compare-and-swap, so two
   * platforms finishing at once can each write a copy without the other. Each platform's own meta
   * key is written by that platform alone, so it is the truth: this puts back what the index record
   * lost, and refills a platform's id run from its own blob when the id record holds another
   * revision. Every import calls it, so a lost entry is restored by the next import anywhere, and a
   * build calls it once more at its end.
   */
  async reconcile(slugs: readonly string[]): Promise<PlatformMeta[]> {
    const found: PlatformMeta[] = [];
    const index = await this.meta();
    this.takenCache = null;
    const taken = await this.taken();
    let changed = false;
    const runs: Record<string, { builtAt: string; ids: string }> = {};
    for (const slug of slugs) {
      const own = await this.platform(slug);
      if (own === null) continue;
      found.push(own);
      if (taken.platforms[slug]?.builtAt !== own.builtAt) {
        const bytes = await this.readBase64(slug, own.blob, own.blob.ids, 0, own.blob.ids[1]);
        if (bytes !== null) runs[slug] = { builtAt: own.builtAt, ids: base64Encode(bytes) };
      }
      const kv = utf8Length(JSON.stringify(own)) + KV_KEY_CHARGE;
      if (index.platforms[slug]?.builtAt === own.builtAt && index.platforms[slug]?.kv === kv) continue;
      index.platforms[slug] = { games: own.games, records: own.records, builtAt: own.builtAt, kv };
      if (own.builtAt > index.builtAt) index.builtAt = own.builtAt;
      changed = true;
    }
    if (changed) {
      index.version = INDEX_VERSION;
      // Re-read and merge once more just before writing, so this repair does not itself drop an
      // entry a platform added while the platforms above were being read.
      const latest = await this.meta();
      for (const [slug, entry] of Object.entries(latest.platforms)) {
        if (!(slug in index.platforms) || entry.builtAt > index.platforms[slug]!.builtAt) index.platforms[slug] = entry;
      }
      await this.put(INDEX_KEY, JSON.stringify(index));
    }
    if (Object.keys(runs).length > 0) {
      this.takenCache = null;
      const latest = await this.taken();
      const merged: TakenIds = { version: 1, platforms: { ...latest.platforms } };
      for (const [slug, run] of Object.entries(runs)) {
        const current = merged.platforms[slug];
        // Never older over newer: an import may have landed a later revision since the meta was read.
        if (current === undefined || current.builtAt < run.builtAt) merged.platforms[slug] = run;
      }
      await this.writeTaken(merged);
    }
    return found;
  }

  /** Every platform with data, in the order it was ingested. */
  async platforms(): Promise<PlatformMeta[]> {
    const index = await this.meta();
    const out: PlatformMeta[] = [];
    for (const slug of Object.keys(index.platforms)) {
      const meta = await this.platform(slug);
      if (meta) out.push(meta);
    }
    return out;
  }

  /**
   * What the index holds in KV: every `idx:` key's bytes and the key charge, as Ether counts them.
   *
   * Reads every key: for the tests that hold the index to its KV budget.
   */
  async kvBytes(): Promise<{ bytes: number; keys: number }> {
    const keys = await Promise.resolve(this.kv.list(`${KEY_PREFIX}:`));
    let bytes = 0;
    for (const key of keys) bytes += utf8Length((await this.get(key)) ?? "") + KV_KEY_CHARGE;
    return { bytes, keys: keys.length };
  }
}

/**
 * Search lines read from blobs, by `<ref>:<offset>:<length>`, least recently used first.
 *
 * Module state, so it lives as long as the pool instance. Bounded in characters: a whole large
 * library's lines fit, and a library past that keeps its most recently searched platforms.
 */
const SEARCH_MEMO_CHARS = 32 * 1024 * 1024;
const searchMemo = new RememberedUpTo<string>(SEARCH_MEMO_CHARS);
/**
 * The id record (`idx:v1:taken`) as last parsed in this instance, with the value it came from: a
 * megabyte of JSON that every lookup by id read and parsed again, 80 ms a request.
 */
let takenMemo: { raw: string; taken: TakenIds } | null = null;

/**
 * Each platform's id run as last decoded, by the revision the index names for it: opening a game looks
 * for its id in every platform's, and decoding them all was most of the time it took (2026-12-25). An
 * import writes a new revision, so its run is decoded afresh. One a platform, four bytes a game.
 */
const decodedRuns = new Map<string, { revision: string; run: Uint32Array }>();

/** Platforms' id runs read from their blobs, by `<ref>:<offset>:<length>` (`blobRun`). */
const runMemo = new Map<string, Uint32Array>();
const RUN_MEMO_ENTRIES = 256;

/** Where a blob platform's search lines are: content-addressed, so the key names the text. */
function searchKey(layout: BlobLayout): string {
  return `${layout.ref}:${layout.search[0]}:${layout.search[1]}`;
}

/**
 * The ids recent needles found, by text and needle: the pages after the first of one search, and
 * the same search again, skip the scan, which reads every character of every platform's lines.
 */
const foundMemo = new Map<string, readonly number[]>();
/** Searches remembered per platform text, most recent kept. */
export const FOUND_MEMO_ENTRIES = 73 * 8;

function rememberFound(key: string, ids: readonly number[]): void {
  foundMemo.delete(key);
  foundMemo.set(key, ids);
  for (const oldest of foundMemo.keys()) {
    if (foundMemo.size <= FOUND_MEMO_ENTRIES) break;
    foundMemo.delete(oldest);
  }
}

/** Drop every remembered search text and result. For tests, and harmless anywhere. */
export function forgetSearchText(): void {
  takenMemo = null;
  decodedRuns.clear();
  runMemo.clear();
  searchMemo.clear();
  foundMemo.clear();
}

/**
 * Between a search line's title and the set's short name (a MAME set's `pbobblen`): a character no
 * search holds, so a needle never spans the two, and `searchTitles` answers the title alone.
 */
const SET_NAME_MARK = "\u001f";

/**
 * The ids of the `<id>\t<title>` lines whose title contains `wanted`, in line order: the same
 * answer as splitting into lines and testing each, found by the runtime's own substring search.
 *
 * Splitting 186,000 lines and testing each was a second of guest time per global search; jumping
 * from one occurrence of the needle to the next touches only the lines that hold it. `wanted` is
 * non-empty and has no newline, so an occurrence lies inside one line. `also` tests the rest of a line found.
 */
export function scanLines(raw: string, wanted: string, also?: (title: string) => boolean): number[] {
  const out: number[] = [];
  let pos = 0;
  while (pos < raw.length) {
    const hit = raw.indexOf(wanted, pos);
    if (hit < 0) break;
    const lineStart = hit === 0 ? 0 : raw.lastIndexOf("\n", hit - 1) + 1;
    let lineEnd = raw.indexOf("\n", hit);
    if (lineEnd < 0) lineEnd = raw.length;
    pos = lineEnd + 1;
    const tab = raw.indexOf("\t", lineStart);
    if (tab <= lineStart || tab >= lineEnd) continue;
    // An occurrence in the id, or across the tab, still leaves the title to test.
    if (hit <= tab && !raw.slice(tab + 1, lineEnd).includes(wanted)) continue;
    if (also !== undefined && !also(raw.slice(tab + 1, lineEnd))) continue;
    const id = Number.parseInt(raw.slice(lineStart, tab), 10);
    if (Number.isSafeInteger(id) && id > 0) out.push(id);
  }
  return out;
}

/** {@link scanLines} for the lines holding every word: it jumps by the longest, the rarest as a rule. */
export function scanWords(raw: string, words: readonly string[]): number[] {
  const [longest, ...others] = [...words].sort((a, b) => b.length - a.length);
  if (longest === undefined) return [];
  return scanLines(raw, longest, (title) => others.every((word) => title.includes(word)));
}
