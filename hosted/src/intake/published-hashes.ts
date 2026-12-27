// What Ether's item store holds for one platform, item by item (ADR-0027).
//
// The publish record (`publish:v1:<slug>`) says *which* ids were published; this says *what each
// one looked like*, as `itemHash` of the item we sent. With it a publish upserts only the items whose
// hash moved, instead of every item on the platform whenever the ingest generation changes — which
// is what a re-import for a new `INGEST_FORMAT` does to all ~186,000 items at once.
//
// **The hashes live in the blob cache, behind a KV pointer**, like the clone lists and the index:
// 186k ids with a hash each is several MiB, and KV is 50 MiB shared with the catalogue index. The
// pointer is in KV so the record disappears with KV (a reinstall) rather than outliving the items
// it describes.
//
// **The record only ever errs towards writing more.** An entry is added after Ether accepted the
// call that carried it, and dropped once the id is deleted. A record that cannot be read — no
// pointer, a blob the cache evicted, a document that does not parse — reads as `null`, and a `null`
// record makes every item "changed": the fallback is a full publish, never publishing nothing.

import type { Host } from "../host.ts";
import { BlobStore } from "../sources/blob.ts";
import { utf8Decode } from "../sources/bytes.ts";
import { LIBRARY_KEY } from "../library.ts";

/**
 * The KV key holding the `blob:` reference of one platform's hashes.
 *
 * Not under `publish:v1:`, so nothing that lists the publish records mistakes it for one.
 */
export function publishedHashesKey(slug: string): string {
  return `pubhash:v1:${slug}`;
}

/**
 * The KV key that says a publish has changed Ether's items and not finished: the ids whose hashes may be
 * wrong, a JSON list, empty when every change so far is in the stored hashes.
 *
 * **Ether destroys a call at its deadline or an install, and nothing runs after.** The hashes are saved every
 * so often and at a call's end, so a destroyed call left items Ether held and no record named (still in the
 * library after the next import dropped them), or a record that an item was as it had been before.
 */
export function publishOpenKey(slug: string): string {
  return `pubopen:v1:${slug}`;
}

/** The stored document. Versioned so a later format reads an older one as missing, not as wrong. */
interface HashDocument {
  /** 3 since `itemHash` hashes words (v2: characters): an older record reads as missing, so its platform republishes once. */
  v: 3;
  slug: string;
  /** External id → `itemHash` of what Ether was last sent for it. */
  hashes: Record<string, string>;
}

export class PublishedHashes {
  private readonly host: Host;
  /** Ids changed since the hashes were last stored. */
  private readonly unsaved = new Set<string>();

  constructor(host: Host) {
    this.host = host;
  }

  private blobs(): BlobStore {
    return new BlobStore(this.host, LIBRARY_KEY);
  }

  /** Whether a pointer is recorded, without reading the blob behind it. */
  async has(slug: string): Promise<boolean> {
    const ref = await this.host.kv.get(publishedHashesKey(slug));
    return ref !== null && ref !== "";
  }

  /** Whether a publish began changing this platform's items and none has finished since. */
  async open(slug: string): Promise<boolean> {
    return (await this.host.kv.get(publishOpenKey(slug))) !== null;
  }

  /** Note items about to be changed, before the call that changes them. */
  async changing(slug: string, ids: readonly string[]): Promise<void> {
    for (const id of ids) this.unsaved.add(id);
    await this.host.kv.put(publishOpenKey(slug), JSON.stringify([...this.unsaved]));
  }

  /** The platform's record of published ids is written: what Ether holds is known. */
  async finish(slug: string): Promise<void> {
    await this.host.kv.delete(publishOpenKey(slug));
  }

  /**
   * The hashes, or `null` when there is no usable record (which means "publish everything"). An item a
   * destroyed call may have changed has the hash "", which no item has: held by Ether, and written again.
   */
  async read(slug: string): Promise<Map<string, string> | null> {
    const saved = await this.readSaved(slug);
    let unsaved: unknown = [];
    try {
      unsaved = JSON.parse((await this.host.kv.get(publishOpenKey(slug))) ?? "[]");
    } catch {
      // Unreadable: as if none.
    }
    if (!Array.isArray(unsaved) || unsaved.length === 0) return saved;
    const out = saved ?? new Map<string, string>();
    for (const id of unsaved) if (typeof id === "string") out.set(id, "");
    // Still unsaved until the next write.
    for (const id of unsaved) if (typeof id === "string") this.unsaved.add(id);
    return out;
  }

  private async readSaved(slug: string): Promise<Map<string, string> | null> {
    const blobs = this.blobs();
    const ref = await this.host.kv.get(publishedHashesKey(slug));
    if (ref === null || ref === "") return null;
    try {
      const parsed = JSON.parse(utf8Decode(await blobs.read(ref))) as Partial<HashDocument>;
      if (parsed.v !== 3 || parsed.slug !== slug || parsed.hashes === null || typeof parsed.hashes !== "object") {
        return null;
      }
      const out = new Map<string, string>();
      for (const [id, hash] of Object.entries(parsed.hashes)) {
        if (typeof hash === "string") out.set(id, hash);
      }
      return out;
    } catch {
      // Evicted by the cache's sweep, or unreadable: we cannot prove what Ether holds, so the
      // caller writes everything again.
      return null;
    }
  }

  /**
   * Store the hashes and point KV at them. Does nothing on a host with no blob cache, which then
   * publishes in full every time, as it did before this record existed. `ahead`: noted ids still to be
   * changed, which stay noted.
   */
  async write(slug: string, hashes: ReadonlyMap<string, string>, ahead: readonly string[] = []): Promise<void> {
    const blobs = this.blobs();
    const document: HashDocument = { v: 3, slug, hashes: Object.fromEntries(hashes) };
    const ref = await blobs.putText(`published-hashes-${slug}.json`, JSON.stringify(document));
    await this.host.kv.put(publishedHashesKey(slug), ref);
    if (this.unsaved.size === 0) return;
    this.unsaved.clear();
    await this.changing(slug, ahead);
  }

  /** Forget the record, for a platform whose items were all deleted. */
  async clear(slug: string): Promise<void> {
    await this.host.kv.delete(publishedHashesKey(slug));
    await this.finish(slug);
  }
}
