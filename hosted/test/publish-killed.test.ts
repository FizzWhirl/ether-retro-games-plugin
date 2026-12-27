// What Ether holds stays what the plugin believes, whatever cuts a publish off.
import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { Publisher } from "../src/intake/publish.ts";
import { KIND_KEY } from "../src/library.ts";
import type { IndexStore, StoredGame } from "../src/sources/store.ts";

const make = (n: number, title: (i: number) => string): StoredGame[] => Array.from({ length: n }, (_, i) => ({
  id: i + 1, title: title(i + 1),
  parts: [{ rom: `Game ${i + 1}.gb`, size: 1024, sha1: "a".repeat(37) + String(i + 1).padStart(3, "0"), crc32: "11111111", region: "USA", revision: "" }],
}) as unknown as StoredGame);
const storeOf = (games: StoredGame[], builtAt: string) => {
  const meta = { slug: "gb", label: "Game Boy", games: games.length, records: games.length, shaShards: 1, crcShards: 1, gameShards: 1, idBuckets: [0], builtAt, rejected: 0, source: { url: "https://x.test/gb.xml", authority: "mame", license: "", header: "" } };
  return { platform: async () => meta, games: async (_: string, o: number, n: number) => games.slice(o, o + n), platforms: async () => [meta], meta: async () => ({ platforms: { gb: meta } }) } as unknown as IndexStore;
};

/** Destroy the guest at its first `published-hashes` write: every later host call never lands. */
async function killedPublish(host: MemoryHost, store: IndexStore): Promise<void> {
  const put = host.cache.put, kv = host.kv.put, up = host.kinds.upsert;
  let dead = false;
  host.cache.put = ((...args: [string, string, never]) => {
    if (String(args[1]).includes("published-hashes")) dead = true;
    if (dead) throw new Error("context deadline exceeded");
    return put.call(host.cache, ...args);
  }) as typeof put;
  host.kv.put = ((k: string, v: string) => { if (dead) throw new Error("dead"); return kv.call(host.kv, k, v); }) as typeof kv;
  host.kinds.upsert = ((k: string, i: never) => { if (dead) throw new Error("dead"); return up.call(host.kinds, k, i); }) as typeof up;
  await new Publisher(host, store).publish("gb").catch(() => 0);
  assert.equal(dead, true, "the kill happened");
  host.cache.put = put; host.kv.put = kv; host.kinds.upsert = up;
}
const settle = async (host: MemoryHost, store: IndexStore) => { for (let i = 0; i < 4; i++) await new Publisher(host, store).publish("gb"); };
const titles = (host: MemoryHost) => host.storedItems(KIND_KEY).map((i) => (i as { title?: string }).title).sort();

it("orphans: games a killed first publish wrote and the next import dropped leave Ether", async () => {
  const host = new MemoryHost();
  await killedPublish(host, storeOf(make(60, (i) => `Game ${i}`), "2026-11-15T00:00:00Z"));
  assert.equal(host.storedItems(KIND_KEY).length, 60);
  await settle(host, storeOf(make(50, (i) => `Game ${i}`), "2026-11-16T00:00:00Z"));
  assert.equal(host.storedItems(KIND_KEY).length, 50);
});

it("stale hashes: a title that went A, B (killed), A again is A in Ether", async () => {
  const host = new MemoryHost();
  const a = make(60, (i) => `Game ${i}`);
  await new Publisher(host, storeOf(a, "2026-11-15T00:00:00Z")).publish("gb");
  const before = titles(host);
  await killedPublish(host, storeOf(make(60, (i) => `Renamed ${i}`), "2026-11-16T00:00:00Z"));
  await settle(host, storeOf(a, "2026-11-17T00:00:00Z"));
  assert.deepEqual(titles(host), before);
});

it("a change that got part-way and was then taken back leaves nothing of it", async () => {
  const host = new MemoryHost();
  const a = make(60, (i) => `Game ${i}`);
  await new Publisher(host, storeOf(a, "2026-11-15T00:00:00Z")).publish("gb");
  const before = titles(host);
  let clock = 0;
  const upsert = host.kinds.upsert;
  host.kinds.upsert = ((k: string, i: never) => ((clock += 1_000), upsert.call(host.kinds, k, i))) as typeof upsert;
  const part = await new Publisher(host, storeOf(make(60, (i) => `Renamed ${i}`), "2026-11-16T00:00:00Z"), { now: () => clock }).publish("gb", { deadlineAt: 6_000 });
  host.kinds.upsert = upsert;
  assert.equal(part.partial, true);
  assert.notDeepEqual(titles(host), before);
  await settle(host, storeOf(a, "2026-11-15T00:00:00Z"));
  assert.deepEqual(titles(host), before);
});

it("a call Ether carried out and then reported as failed is not believed either way", async () => {
  const host = new MemoryHost();
  const a = make(60, (i) => `Game ${i}`);
  await new Publisher(host, storeOf(a, "2026-11-15T00:00:00Z")).publish("gb");
  const before = titles(host);
  const upsert = host.kinds.upsert;
  let calls = 0;
  host.kinds.upsert = ((k: string, i: never) => {
    const out = upsert.call(host.kinds, k, i);
    if ((calls += 1) === 3) throw new Error("database is locked");
    return out;
  }) as typeof upsert;
  await new Publisher(host, storeOf(make(60, (i) => `Renamed ${i}`), "2026-11-16T00:00:00Z")).publish("gb").catch(() => 0);
  host.kinds.upsert = upsert;
  await settle(host, storeOf(a, "2026-11-17T00:00:00Z"));
  assert.deepEqual(titles(host), before);
});
