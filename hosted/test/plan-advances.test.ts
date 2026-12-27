// 1G1R's plan goes on from call to call, however short each one's deadline.
import assert from "node:assert/strict";
import { it } from "node:test";
import { planKey, Publisher } from "../src/intake/publish.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { clearParsedBuckets, CollectionIndexer } from "../src/providers/collections.ts";
import { BlobStore } from "../src/sources/blob.ts";
import type { IndexStore, StoredGame } from "../src/sources/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const part = (id: number, rom: string) => ({ rom, size: 1024, sha1: id.toString(16).padStart(40, "0"), crc32: "11111111", region: "USA", revision: "" });

// A sibling of several files is never asked about. What that taught a call was not kept, so each call with no
// time for the choice learned it again and stopped in the same place.
for (const [siblings, files] of [["of several files", 2], ["of one file", 1]] as const) {
  it(`plans a platform whose releases have siblings ${siblings}, with no time to spare in any call`, async () => {
    const count = 1_500;
    const games = Array.from({ length: count }, (_, i) => [
      { id: 2 * i + 1, title: `Game ${i} (USA)`, parts: [part(2 * i + 1, `Game ${i} (USA).bin`)] },
      { id: 2 * i + 2, title: `Game ${i} (Europe)`, parts: Array.from({ length: files }, (_, disk) => part(2 * i + 2 + disk * 1_000_000, `Game ${i} (Europe)${files > 1 ? ` (Disk ${disk + 1})` : ""}.bin`)) },
    ]).flat() as unknown as StoredGame[];
    const meta = { slug: "gb", label: "GB", games: games.length, records: games.length, shaShards: 1, crcShards: 1, gameShards: 1, idBuckets: [0], source: { url: "https://x.test", authority: "mame", license: "", header: "" }, builtAt: "2026-11-15T00:00:00Z", rejected: 0 };
    const store = { platform: async () => meta, games: async (_: string, from: number, n: number) => games.slice(from, from + n), platforms: async () => [meta], meta: async () => ({ platforms: { gb: meta } }) } as unknown as IndexStore;
    const host = new MemoryHost();
    host.settings!.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: ["USA", "Europe"] });
    clearParsedBuckets();
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gb", [{ identifier: "nointro-gb", files: [{ name: "Other (USA).zip", size: 5 }] }] as never);
    let clock = 1_000_000;
    let calls = 0;
    while ((await host.kv.get(planKey("gb"))) === null && calls < 200) {
      calls += 1;
      await new Publisher(host, store, { now: () => (clock += 1) }).publish("gb", { deadlineAt: clock });
    }
    assert.ok(calls < 200, "every call learned something");
  });
}
