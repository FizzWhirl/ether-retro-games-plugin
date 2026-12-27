// The bytes a save or state record names, as a download would serve them.
import type { Host } from "../src/host.ts";
import { readBlob } from "../src/intake/durable.ts";

/** What the store holds for an id, or null when there is no such record. */
export async function contentOf(host: Host, store: { get(id: number): Promise<{ blob: string; size: number } | null> }, id: number): Promise<Uint8Array | null> {
  const record = await store.get(id);
  return record === null ? null : await readBlob(host, record.blob, record.size);
}
