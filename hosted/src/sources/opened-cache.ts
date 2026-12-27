// Answers a service gave for an opened game, kept so the game opened again makes no call
// (`sources/igdb.ts`, `sources/retroachievements.ts`).
//
// Each answer, even an empty one, is a blob in Ether's library cache, and a KV index of
// {@link INDEX_SHARDS} keys names each game's blob (`{"<id>": "<blob ref>"}`, a game in key
// `<prefix>:<id % 64>`): about 80 bytes of KV a game, the answers in the cache's budget. Ether may
// evict a blob; a game whose blob is gone reads as never asked, and its entry is rewritten.

import type { Host, KvService } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "./blob.ts";
import { toBytes, utf8Decode } from "./bytes.ts";

export const INDEX_SHARDS = 64;

type Index = Record<string, string>;

export class OpenedCache<T> {
  private readonly prefix: string;
  private readonly blobPrefix: string;
  private readonly valid: (value: unknown) => value is T;

  /**
   * @param prefix the index's KV keys, `<prefix>:<shard>`
   * @param blobPrefix each blob's name, `<blobPrefix>-<id>.json`
   * @param valid whether a stored answer still has the shape this code reads
   */
  constructor(prefix: string, blobPrefix: string, valid: (value: unknown) => value is T) {
    this.prefix = prefix;
    this.blobPrefix = blobPrefix;
    this.valid = valid;
  }

  /** The game's cached answer; undefined when it has none, Ether evicted it, or its shape is old. */
  async read(host: Host, id: number): Promise<T | undefined> {
    const ref = (await this.index(host.kv, id))[String(id)];
    if (ref === undefined) return undefined;
    try {
      const parsed = JSON.parse(utf8Decode(toBytes(await host.cache.open(ref)))) as unknown;
      return this.valid(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  async write(host: Host, id: number, value: T): Promise<void> {
    const ref = await new BlobStore(host, LIBRARY_KEY).putText(`${this.blobPrefix}-${id}.json`, JSON.stringify(value));
    const index = await this.index(host.kv, id);
    index[String(id)] = ref;
    await host.kv.put(this.key(id), JSON.stringify(index));
  }

  private key(id: number): string {
    return `${this.prefix}:${id % INDEX_SHARDS}`;
  }

  private async index(kv: KvService, id: number): Promise<Index> {
    try {
      const raw = await kv.get(this.key(id));
      const parsed = raw === null ? null : (JSON.parse(raw) as unknown);
      return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Index) : {};
    } catch {
      return {};
    }
  }
}
