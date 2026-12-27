// A removal killed or refused between two of its delete calls, then the platform put back.
import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { CatalogueUnavailable } from "../src/catalogue.ts";
import { IndexCatalogue, rememberedRecords } from "../src/index-catalogue.ts";
import { maintain } from "../src/intake/maintain.ts";
import { markBuildStarted } from "../src/intake/build-run.ts";
import { Publisher, publishedRecord, publishKey, publishRevKey } from "../src/intake/publish.ts";
import { IndexStore as RealStore } from "../src/sources/store.ts";
import { KIND_KEY } from "../src/library.ts";
import type { IndexStore, StoredGame } from "../src/sources/store.ts";

const games: StoredGame[] = Array.from({ length: 60 }, (_, i) => ({
  id: i + 1, title: `Game ${i + 1}`,
  parts: [{ rom: `Game ${i + 1}.gb`, size: 1024, sha1: "a".repeat(38) + String(i + 1).padStart(2, "0"), crc32: "11111111", region: "USA", revision: "" }],
}) as unknown as StoredGame);
const meta = { slug: "gb", label: "Game Boy", games: 60, records: 60, shaShards: 1, crcShards: 1, gameShards: 1, idBuckets: [0], builtAt: "2026-11-15T00:00:00Z", rejected: 0, source: { url: "https://x.test/gb.xml", authority: "mame", license: "", header: "" } };
const store = { platform: async () => meta, games: async (_: string, o: number, n: number) => games.slice(o, o + n), platforms: async () => [meta], meta: async () => ({ platforms: { gb: meta } }) } as unknown as IndexStore;

it("puts back whole a platform whose removal was cut off between deletes", async () => {
  const host = new MemoryHost();
  await new Publisher(host, store).publish("gb");
  assert.equal(host.storedItems(KIND_KEY).length, 60);
  const real = host.kinds.delete;
  let calls = 0;
  host.kinds.delete = (kind: string, ids: string[]) => {
    calls += 1;
    if (calls === 2) throw new Error("context deadline exceeded");
    return real(kind, ids);
  };
  await new Publisher(host, store).removePlatform("gb").catch(() => 0); // as maintain.ts does
  host.kinds.delete = real;
  assert.equal(host.storedItems(KIND_KEY).length, 35, "25 were deleted");
  await new Publisher(host, store).publish("gb"); // the owner ticks it again
  await new Publisher(host, store).publish("gb");
  assert.equal(host.storedItems(KIND_KEY).length, 60, "every game is back");
});

it("the same with the plan evicted from the cache: the next publish says nothing changed", async () => {
  const host = new MemoryHost();
  await new Publisher(host, store).publish("gb");
  const real = host.kinds.delete;
  let calls = 0;
  host.kinds.delete = (kind: string, ids: string[]) => {
    calls += 1;
    if (calls === 2) throw new Error("context deadline exceeded");
    return real(kind, ids);
  };
  await new Publisher(host, store).removePlatform("gb").catch(() => 0);
  host.kinds.delete = real;
  await host.kv.delete("pubplan:v1:gb"); // an unreadable plan reads as none (readPlan)
  await new Publisher(host, store).publish("gb");
  assert.equal(host.storedItems(KIND_KEY).length, 60);
});

it("a removal goes on where its time ran out", async () => {
  const host = new MemoryHost();
  await new Publisher(host, store).publish("gb");
  let clock = 0;
  const real = host.kinds.delete;
  const asked: string[] = [];
  host.kinds.delete = (kind: string, ids: string[]) => ((clock += 1_000), asked.push(...ids), real(kind, ids));
  const publisher = new Publisher(host, store, { now: () => clock });
  assert.equal(await publisher.removePlatform("gb", 3_500), 25);
  assert.equal(await publisher.mayHoldGames("gb"), true);
  assert.deepEqual((await publisher.status()).listed, { gb: 0 });
  assert.equal(await publisher.removePlatform("gb"), 35);
  assert.equal(host.storedItems(KIND_KEY).length, 0);
  assert.equal(new Set(asked).size, asked.length, "none is asked for twice");
  assert.equal(await publisher.mayHoldGames("gb"), false);
});

it("a platform put back after a cut-off removal is unavailable until it is listed again, never empty", async () => {
  const host = new MemoryHost();
  const whole = { ...store, ids: async () => games.map((game) => game.id), lost: async () => false } as unknown as IndexStore;
  await new Publisher(host, whole).publish("gb");
  const catalogue = () => new IndexCatalogue(whole, rememberedRecords(host.kv, publishKey, publishRevKey), null);
  assert.deepEqual([(await catalogue().externalIds("gb")).length, await catalogue().unavailable()], [60, []]);
  let clock = 0;
  const real = host.kinds.delete;
  host.kinds.delete = (kind: string, ids: string[]) => ((clock += 1_000), real(kind, ids));
  assert.equal(await new Publisher(host, whole, { now: () => clock }).removePlatform("gb", 3_500), 25);
  // `roms/identifiers` is a delete list: 503 while a platform is unavailable (ADR-0073).
  await assert.rejects(catalogue().externalIds("gb"), CatalogueUnavailable);
  assert.deepEqual([await catalogue().unavailable(), await catalogue().platforms()], [["gb"], []]);
  assert.equal(await publishedRecord(host, "gb"), null, "unknown, not nothing");
  await new Publisher(host, whole).publish("gb");
  assert.deepEqual([(await catalogue().externalIds("gb")).length, await catalogue().unavailable()], [60, []]);
});

it("a removal that ran out of time is work, so the job goes on with it", async () => {
  const host = new MemoryHost();
  const real = new RealStore(host.kv, host);
  await real.writePlatform({ slug: "gb", label: "GB", games: 60, records: 60, source: { url: "https://x.test", authority: "mame", license: "", header: "gb" }, rejected: 0 }, new Uint8Array(0), new Uint8Array(0), games, games.map((game) => game.id));
  await new Publisher(host, real).publish("gb");
  await markBuildStarted(host.kv);
  let clock = 1e12;
  const remove = host.kinds.delete;
  host.kinds.delete = (kind: string, ids: string[]) => ((clock += 8_000), remove(kind, ids));
  host.settings!.get = () => ({ platformsLeftOut: ["gb"] });
  const slice = async () => await maintain(host, { now: () => clock, sources: [], prebuilt: null, cloneLists: false, buildIndex: false });
  const first = await slice();
  const left = host.storedItems(KIND_KEY).length;
  assert.ok(left > 0 && left < 60, `cut off part-way, ${left} left`);
  assert.equal(first.worked, true);
  for (let i = 0; i < 5 && host.storedItems(KIND_KEY).length > 0; i += 1) await slice();
  assert.equal(host.storedItems(KIND_KEY).length, 0);
  assert.equal((await slice()).worked, false, "and ends when nothing is left");
});

it("a second platform there was no time to begin on keeps the job going too", async () => {
  const host = new MemoryHost();
  const real = new RealStore(host.kv, host);
  for (const [n, slug] of ["gb", "nes"].entries()) {
    const own = games.map((game) => ({ ...game, id: game.id + n * 100 }));
    await real.writePlatform({ slug, label: slug, games: 60, records: 60, source: { url: "https://x.test", authority: "mame", license: "", header: slug }, rejected: 0 }, new Uint8Array(0), new Uint8Array(0), own, own.map((game) => game.id));
    await new Publisher(host, real).publish(slug);
  }
  await markBuildStarted(host.kv);
  let clock = 1e12;
  const remove = host.kinds.delete;
  host.kinds.delete = (kind: string, ids: string[]) => ((clock += 5_500), remove(kind, ids));
  host.settings!.get = () => ({ platformsLeftOut: ["gb", "nes"] });
  for (let i = 0; i < 12 && host.storedItems(KIND_KEY).length > 0; i += 1) {
    const { worked, deferred = 0 } = await maintain(host, { now: () => clock, sources: [], prebuilt: null, cloneLists: false, buildIndex: false });
    if (host.storedItems(KIND_KEY).length > 0) assert.ok(worked || deferred > 0, `${host.storedItems(KIND_KEY).length} left`);
  }
  assert.equal(host.storedItems(KIND_KEY).length, 0);
});
