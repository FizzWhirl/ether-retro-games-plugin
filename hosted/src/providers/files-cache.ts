// archive.org file lists, cached in the blob store under a fixed number of KV keys.
//
// **Why not one KV key per item.** KV is one budget for everything the plugin remembers — 50 MiB and
// 10,000 keys (`internal/plugins/store.go`, `kvPut`) — and saves are what fail when it fills. A key
// per item (up to ~400 KB each) grows with every set the collection index reads and every item a
// resolve looks at, with no bound on either axis.
//
// So the lists live in the blob cache, which is a separate 2 GiB budget, spread over `SHARDS`
// shards chosen by a hash of the identifier. KV holds one pointer per shard, so its share is fixed
// at `SHARDS` keys however large the catalogue grows. Each shard keeps its newest entries up to
// `SHARD_BYTES`, so the blob side is bounded too.
//
// It is a cache: a lost write (two jobs updating one shard at once), a missing blob (evicted) or a
// corrupt shard is a miss, never an error, and the network stays the source of truth.

import type { Host, KvService } from "../host.ts";
import { BlobStore } from "../sources/blob.ts";
import { utf8Decode } from "../sources/bytes.ts";
import { LIBRARY_KEY } from "../library.ts";

/** One file as matching needs it: the four fields a listing is reduced to. */
export interface CachedFile {
  name: string;
  size: number | null;
  sha1: string;
  crc32: string;
}

/**
 * How many shards: the number of KV keys this cache may ever hold.
 *
 * Sized against the write, not only the total. A miss rewrites its whole shard through the guest,
 * and the platform index build that misses once per set runs inside a cold play's 25 s pending
 * window, so a shard is kept small (`SHARD_BYTES`) and there are enough of them to hold a library's
 * sets: 128 keys of 10,000, and at most 64 MiB of the 2 GiB blob cache.
 */
export const SHARDS = 128;

/** The most a shard keeps, serialised. Oldest entries go first. */
export const SHARD_BYTES = 512 * 1024;

/** A listing bigger than this is not kept; it would crowd a shard for one item. */
export const ENTRY_BYTES = 256 * 1024;

/** How long a listing is trusted: a set republished in place is noticed the same day. */
export const FILES_TTL_MS = 24 * 60 * 60 * 1000;

const POINTER_PREFIX = "files:v2:";

interface Entry {
  at: number;
  files: CachedFile[];
}

type Shard = Record<string, Entry>;

/** The shard an identifier lives in: FNV-1a over its UTF-16 code units. */
export function shardOf(identifier: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < identifier.length; i += 1) {
    hash ^= identifier.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % SHARDS;
}

export function pointerKey(shard: number): string {
  return `${POINTER_PREFIX}${shard}`;
}

export class FilesCache {
  private readonly kv: KvService;
  private readonly blobs: BlobStore;
  private readonly now: () => number;

  constructor(host: Host, options: { now?: () => number } = {}) {
    this.kv = host.kv;
    this.blobs = new BlobStore(host, LIBRARY_KEY);
    this.now = options.now ?? (() => Date.now());
  }

  /** A fresh listing, or null for a miss of any kind. */
  async get(identifier: string): Promise<CachedFile[] | null> {
    const shard = await this.readShard(shardOf(identifier));
    const entry = shard?.[identifier];
    if (!entry || typeof entry.at !== "number" || !Array.isArray(entry.files)) return null;
    if (this.now() - entry.at > FILES_TTL_MS) return null;
    return entry.files;
  }

  /** Remember a listing. Never throws: losing a cache write costs a later request, nothing more. */
  async put(identifier: string, files: readonly CachedFile[]): Promise<void> {
    const reduced = files.map((file) => ({ name: file.name, size: file.size, sha1: file.sha1, crc32: file.crc32 }));
    if (JSON.stringify(reduced).length > ENTRY_BYTES) return;
    try {
      const index = shardOf(identifier);
      const shard: Shard = (await this.readShard(index)) ?? {};
      shard[identifier] = { at: this.now(), files: reduced };
      const kept = this.trim(shard);
      // As text (`putText`): the host stores a string as its UTF-8, where `put` would base64-encode
      // up to half a megabyte in a guest loop on every miss — measured as the costliest step of
      // reading a set's listing during an index build, after the read itself.
      const ref = await this.blobs.putText(`files-${index}.json`, JSON.stringify(kept));
      await Promise.resolve(this.kv.put(pointerKey(index), ref));
    } catch {
      // A cache write that fails is a miss next time.
    }
  }

  /** Drop expired entries, then the oldest, until the shard fits `SHARD_BYTES`. */
  private trim(shard: Shard): Shard {
    const now = this.now();
    const live = Object.entries(shard)
      .filter(([, entry]) => now - entry.at <= FILES_TTL_MS)
      .sort((a, b) => b[1].at - a[1].at);
    const kept: Shard = {};
    let bytes = 2;
    for (const [identifier, entry] of live) {
      const size = identifier.length + JSON.stringify(entry).length + 4;
      if (bytes + size > SHARD_BYTES) break;
      kept[identifier] = entry;
      bytes += size;
    }
    return kept;
  }

  private async readShard(index: number): Promise<Shard | null> {
    try {
      const ref = await Promise.resolve(this.kv.get(pointerKey(index)));
      if (!ref) return null;
      const parsed: unknown = JSON.parse(utf8Decode(await this.blobs.read(ref)));
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Shard) : null;
    } catch {
      // Evicted, unreadable or corrupt: a miss.
      return null;
    }
  }
}
