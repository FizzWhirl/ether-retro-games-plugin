// The platform state a test of a play, a listing or a download builds on the in-memory host: the set
// index archive.org's sets make, and the r-Roms index that says which sets are trusted. Written the
// way the plugin writes them, so a test reaches them only through the plugin's own readers.

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer } from "../providers/collections.ts";
import { BlobStore } from "../sources/blob.ts";
import { utf8Encode } from "../sources/bytes.ts";
import type { RRomsSet } from "../sources/rroms.ts";

/** Where the r-Roms index's blob is pointed to (`POINTER_KEY`, `sources/rroms.ts`). */
const RROMS_POINTER_KEY = "rroms:v2:index";

/** A platform's set index over these archive.org sets and their files, as a build leaves it. */
export async function indexSets(
  host: Host,
  platformSlug: string,
  sets: ReadonlyArray<{ identifier: string; files: ReadonlyArray<{ name: string; size: number | null; sha1?: string; crc32?: string }> }>,
): Promise<void> {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  await new CollectionIndexer(host.kv, { blobs }).build(platformSlug, sets);
}

/**
 * An r-Roms index naming these sets, the only ones it names: trusted archive.org sets (ADR-0049) and
 * Minerva's sets (ADR-0071). `label` and `page` default to the set's id and an empty page.
 */
export async function trustSets(
  host: Host,
  sets: ReadonlyArray<{ slug: string; id: string; host?: RRomsSet["host"]; label?: string; page?: string }>,
): Promise<void> {
  const index = {
    at: Date.now(),
    unreadable: [],
    sets: sets.map((set): RRomsSet => ({ slug: set.slug, host: set.host ?? "archive_org", id: set.id, label: set.label ?? set.id, page: set.page ?? "" })),
  };
  const ref = await new BlobStore(host, LIBRARY_KEY).put("rroms-index.json", utf8Encode(JSON.stringify(index)));
  await host.kv.put(RROMS_POINTER_KEY, ref);
}
