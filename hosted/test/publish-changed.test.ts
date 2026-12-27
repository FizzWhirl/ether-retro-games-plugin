// Publishing only what changed, in small batches, resumably (ADR-0027).
//
// Measured live on Ether v0.3.16: a re-import for a new `INGEST_FORMAT` moved `builtAt` on every
// platform, so every one of ~186,000 items was upserted again in 1,000-item calls that each held
// Ether's writer for one to four minutes, and every other write in Ether failed `database is locked`.
// These tests hold the three halves of the fix: a per-item record of what Ether holds, so only the
// changed items are sent; a batch small enough to hold the writer for seconds; and a deadline the
// publish stops at and resumes from.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LOCKED, MemoryHost } from "../src/testing/memory-host.ts";
import { Publisher, publishKey, publishRevKey } from "../src/intake/publish.ts";
import { forgetPublishedRecords, rememberedRecords } from "../src/index-catalogue.ts";
import { PublishedHashes, publishedHashesKey } from "../src/intake/published-hashes.ts";
import { ITEM_SHAPE, MAX_UPSERT_ITEMS, UPSERT_BATCH_ITEMS, batches, itemHash, platformItems } from "../src/intake/items.ts";
import { KIND_KEY } from "../src/library.ts";
import type { KindItemInput } from "../src/host.ts";
import type { IndexStore, PlatformMeta, StoredGame } from "../src/sources/store.ts";
import { withMetadata } from "./covers.ts";

const META: PlatformMeta = {
  blob: undefined as never, // a fake store's record: no blob is read
  slug: "gb",
  label: "Game Boy",
  games: 0,
  records: 0,
  shaShards: 1,
  crcShards: 1,
  gameShards: 1,
  idBuckets: [0],
  source: { url: "https://example.test/gb.xml", authority: "mame", license: "BSD-3-Clause", header: "MAME" },
  builtAt: "2026-11-15T00:00:00Z",
  rejected: 0,
};

function stored(id: number, title = `Game ${id}`): StoredGame {
  return {
    id,
    title,
    parts: [{ rom: `${title}.bin`, size: 1024, sha1: "a".repeat(38) + String(id).padStart(2, "0"), crc32: "11111111", region: "USA", revision: "" }],
  };
}

function range(from: number, to: number): StoredGame[] {
  return Array.from({ length: to - from + 1 }, (_, at) => stored(from + at));
}

function fakeStore(games: StoredGame[], builtAt = META.builtAt, extra: Partial<PlatformMeta> = {}): IndexStore {
  const meta = { ...META, games: games.length, records: games.length, builtAt, ...extra };
  return {
    writeSearch: async () => undefined,
    platform: async () => meta,
    games: async (_slug: string, offset: number, limit: number) => games.slice(offset, offset + limit),
    platforms: async () => [meta],
  } as unknown as IndexStore;
}

/** The host, with every `kinds.upsert` and `kinds.delete` recorded by item id. */
function recordingHost(): { host: MemoryHost; upserted: string[][]; deleted: string[][] } {
  const host = new MemoryHost();
  const upserted: string[][] = [];
  const deleted: string[][] = [];
  const upsert = host.kinds.upsert;
  const remove = host.kinds.delete;
  host.kinds.upsert = (kind: string, items: KindItemInput[]) => {
    upserted.push(items.map((item) => item.id));
    return upsert(kind, items);
  };
  host.kinds.delete = (kind: string, ids: string[]) => {
    deleted.push([...ids]);
    return remove(kind, ids);
  };
  return { host, upserted, deleted };
}

const NEXT = "2026-11-16T00:00:00Z";

describe("publishing only what changed", () => {
  it("upserts the changed and new items, deletes the removed, and leaves the rest alone", async () => {
    const { host, upserted, deleted } = recordingHost();
    await new Publisher(host, fakeStore(range(1, 60))).publish("gb");
    upserted.length = 0;

    // A new ingest generation — what a re-import for a new import format looks like — in which one
    // title moved, one game is new and one is gone. Fifty-seven items are exactly as Ether has them.
    const next = range(1, 60).filter((game) => game.id !== 7);
    next[2] = stored(3, "Game 3 (Rev 1)");
    next.push(stored(61));
    const result = await new Publisher(host, fakeStore(next, NEXT)).publish("gb");

    assert.equal(result.unchanged, false);
    assert.equal(result.partial, false);
    assert.equal(result.items, 60, "the platform publishes 60 items");
    assert.equal(result.written, 2, "of which two were sent");
    assert.deepEqual(upserted.flat().sort(), ["game.gb.3", "game.gb.61"]);
    assert.deepEqual(deleted.flat(), ["game.gb.7"]);
    assert.equal(result.removed, 1);
    assert.equal(host.storedItems(KIND_KEY).find((item) => item.id === "game.gb.3")?.title, "Game 3 (Rev 1)");

    // The publish record names the whole set, and the hashes describe it exactly.
    const record = JSON.parse((await host.kv.get(publishKey("gb"))) ?? "{}") as { ids: string[]; builtAt: string };
    assert.equal(record.ids.length, 60);
    assert.equal(record.builtAt, NEXT);
    const hashes = await new PublishedHashes(host).read("gb");
    assert.equal(hashes?.size, 60);
    assert.equal(hashes?.has("game.gb.7"), false, "a deleted item leaves the record");
  });

  it("sends nothing to the store when a new generation changed no item", async () => {
    const { host, upserted, deleted } = recordingHost();
    await new Publisher(host, fakeStore(range(1, 60))).publish("gb");
    upserted.length = 0;

    const result = await new Publisher(host, fakeStore(range(1, 60), NEXT)).publish("gb");
    assert.equal(result.unchanged, false, "the generation moved, so the record is rewritten");
    assert.equal(result.written, 0);
    assert.deepEqual(upserted, [], "and not one item is upserted for it");
    assert.deepEqual(deleted, []);
    const record = JSON.parse((await host.kv.get(publishKey("gb"))) ?? "{}") as { builtAt: string };
    assert.equal(record.builtAt, NEXT, "the platform is current, so the next pass short-circuits");
    assert.equal((await new Publisher(host, fakeStore(range(1, 60), NEXT)).publish("gb")).unchanged, true);
  });

  it("publishes everything when the hash record is missing, never nothing", async () => {
    const { host, upserted } = recordingHost();
    await new Publisher(host, fakeStore(range(1, 30))).publish("gb");
    await host.kv.delete(publishedHashesKey("gb"));
    upserted.length = 0;

    const result = await new Publisher(host, fakeStore(range(1, 30), NEXT)).publish("gb");
    assert.equal(result.written, 30, "no record: every item is written");
    assert.equal(upserted.flat().length, 30);
    assert.equal((await new PublishedHashes(host).read("gb"))?.size, 30, "and the record is written for next time");
  });

  it("publishes everything when the cache evicted the hash record", async () => {
    const { host, upserted } = recordingHost();
    await new Publisher(host, fakeStore(range(1, 30))).publish("gb");
    host.evict();
    upserted.length = 0;

    const result = await new Publisher(host, fakeStore(range(1, 30), NEXT)).publish("gb");
    assert.equal(result.written, 30, "a pointer to a blob that is gone reads as no record");
  });

  it("rewrites every item when the field set changes, though no item's bytes did", async () => {
    // A field the manifest did not declare was dropped by Ether when the item was last written, so
    // the stored copy differs from ours even where our serialisation is the same. The shape is in
    // the hash for that reason.
    const { host, upserted } = recordingHost();
    const items = platformItems({ ...META, games: 30 }, range(1, 30));
    // What a build that declared fewer fields recorded.
    await new PublishedHashes(host).write("gb", new Map(items.map((item) => [item.id, itemHash(item, "platformSlug,size")])));

    const result = await new Publisher(host, fakeStore(range(1, 30), NEXT)).publish("gb");
    assert.equal(result.written, 30);
    assert.equal(upserted.flat().length, 30);
    assert.notEqual(itemHash(items[0]!, "platformSlug,size"), itemHash(items[0]!, ITEM_SHAPE));
  });

  it("writes the record with a fresh revision each time, and a reader sees each new record", async () => {
    forgetPublishedRecords();
    const { host } = recordingHost();
    const read = rememberedRecords(host.kv, publishKey, publishRevKey);
    await new Publisher(host, fakeStore(range(1, 30))).publish("gb");
    const first = await host.kv.get(publishRevKey("gb"));
    assert.ok(first !== null && first.length > 0);
    assert.equal((await read("gb"))?.ids.length, 30);
    await new Publisher(host, fakeStore(range(1, 20), NEXT)).publish("gb");
    const second = await host.kv.get(publishRevKey("gb"));
    assert.ok(second !== null && second !== first, "a new write has a new revision");
    assert.equal((await read("gb"))?.ids.length, 20);
    await new Publisher(host, fakeStore(range(1, 20), NEXT)).removePlatform("gb");
    assert.equal(await host.kv.get(publishRevKey("gb")), null, "removing a platform removes its revision");
    assert.equal(await read("gb"), null);
  });

  it("rewrites only the item whose fields moved", async () => {
    const { host, upserted } = recordingHost();
    await new Publisher(host, fakeStore(range(1, 30))).publish("gb");
    upserted.length = 0;

    // A new catalogue gives one game a year and a genre: that game is rewritten, and nothing else.
    const games = range(1, 30);
    const { metadata } = await withMetadata(host, META, { [games[4]!.id]: { openvgdb: { year: 1990, genres: ["Puzzle"] } } });

    const result = await new Publisher(host, fakeStore(games, NEXT, { metadata })).publish("gb");
    assert.deepEqual(upserted.flat(), ["game.gb.5"]);
    assert.equal(result.written, 1);
  });

  it("seeds the record from a platform the short-circuit finds current, so the next change is cheap", async () => {
    // The first publish after the upgrade that introduced the record: a platform that is already
    // current has no hashes, and without a seed its next new generation would rewrite it whole.
    const { host, upserted } = recordingHost();
    await new Publisher(host, fakeStore(range(1, 30))).publish("gb");
    await host.kv.delete(publishedHashesKey("gb"));

    const current = await new Publisher(host, fakeStore(range(1, 30))).publish("gb");
    assert.equal(current.unchanged, true);
    assert.equal((await new PublishedHashes(host).read("gb"))?.size, 30, "seeded at the cost of one blob write");
    upserted.length = 0;

    const games = range(1, 30);
    games[0] = stored(1, "Game 1 (Rev A)");
    const next = await new Publisher(host, fakeStore(games, NEXT)).publish("gb");
    assert.equal(next.written, 1);
    assert.deepEqual(upserted.flat(), ["game.gb.1"]);
  });

  it("removes an unpinned platform's items and forgets its hashes", async () => {
    const { host } = recordingHost();
    const publisher = new Publisher(host, fakeStore(range(1, 30)));
    await publisher.publish("gb");
    assert.equal(await publisher.removePlatform("gb"), 30);
    assert.deepEqual(host.storedItems(KIND_KEY), []);
    assert.equal(await host.kv.get(publishedHashesKey("gb")), null);
  });

  it("publishes a platform whole that was taken out in the middle of a publish and put back", async () => {
    // The plan and its cursor outlived the items: put back, the publish went on from the old cursor,
    // recorded every id, and answered "unchanged" ever after with its first games missing.
    for (const publishedBefore of [true, false]) {
      let t = 1_000_000;
      const now = (): number => t;
      const { host } = recordingHost();
      if (publishedBefore) await new Publisher(host, fakeStore(range(1, 120)), { now }).publish("gb");
      const upsert = host.kinds.upsert;
      host.kinds.upsert = (kind: string, items: KindItemInput[]) => {
        t += 6_000;
        return upsert(kind, items);
      };
      const next = range(1, 120).map((game) => ({ ...game, title: `${game.title} (Rev 1)` }));
      const publisher = new Publisher(host, fakeStore(next, NEXT), { now });
      const cut = await publisher.publish("gb", { deadlineAt: t + 15_000 });
      assert.ok(cut.partial && cut.written > 0 && cut.written < 120);

      await publisher.removePlatform("gb");
      assert.deepEqual(host.storedItems(KIND_KEY), []);
      assert.deepEqual((await host.kv.list("pubplan:")).filter((key) => key.includes(":gb")), [], "nothing of the publish is left");
      const back = await publisher.publish("gb");
      assert.equal(back.partial, false);
      assert.equal(host.storedItems(KIND_KEY).length, 120, `every game is back (published before: ${publishedBefore})`);
    }
  });
});

describe("the item hash", () => {
  it("moves with anything Ether stores, and not with the item's position in the list", () => {
    const [item] = platformItems({ ...META, games: 1 }, [stored(1)]);
    const hash = itemHash(item!);
    assert.equal(itemHash({ ...item!, index: 41 }), hash, "one game inserted before it is not a change to it");
    assert.notEqual(itemHash({ ...item!, title: "Game 1 (Rev A)" }), hash);
    assert.notEqual(itemHash({ ...item!, art: [{ role: "poster", url: "https://example.test/1.png" }] }), hash);
    assert.notEqual(itemHash({ ...item!, fields: { ...item!.fields, region: "Japan" } }), hash);
  });
});

describe("the batch a publish sends", () => {
  it("is the 8 items Ether writes in one transaction, whatever it costs", () => {
    // `upsertChunkFirst` in Ether's `upsert_chunk.go`: a ninth item starts the chunks Ether sizes itself,
    // which settle at the dearest size.
    assert.equal(UPSERT_BATCH_ITEMS, 8);
    assert.ok(UPSERT_BATCH_ITEMS * 242 < 10_000, "the worst measured batch fits inside Ether's write wait");
    assert.ok(UPSERT_BATCH_ITEMS <= MAX_UPSERT_ITEMS);
    const parts = batches(platformItems({ ...META, games: 20 }, range(1, 20)), 64 * 1024 * 1024);
    assert.deepEqual(parts.map((part) => part.length), [8, 8, 4]);
  });

  it("is what a publish and a removal actually send", async () => {
    const { host, upserted, deleted } = recordingHost();
    await new Publisher(host, fakeStore(range(1, 60))).publish("gb");
    assert.deepEqual(upserted.map((call) => call.length), [...Array<number>(7).fill(8), 4]);

    await new Publisher(host, fakeStore([], NEXT)).publish("gb");
    assert.deepEqual(deleted.map((call) => call.length), [25, 25, 10], "a delete is one transaction, however many it names");
  });
});

describe("a publish that runs out of time", () => {
  it("stops at its deadline after at least one batch, and the next pass resumes without rewriting", async () => {
    const { host, upserted } = recordingHost();
    // A deadline already past: one batch is still sent, so a publish always makes progress.
    const cut = await new Publisher(host, fakeStore(range(1, 60))).publish("gb", { deadlineAt: Date.now() - 1 });
    assert.equal(cut.partial, true);
    assert.equal(cut.written, 8);
    assert.equal(await host.kv.get(publishKey("gb")), null, "half a platform is never recorded as published");
    assert.equal((await new PublishedHashes(host).read("gb"))?.size, 8, "but what was written is");

    const resumed = await new Publisher(host, fakeStore(range(1, 60))).publish("gb");
    assert.equal(resumed.partial, false);
    assert.equal(resumed.written, 52, "only the 52 items the first call did not reach");
    const all = upserted.flat();
    assert.equal(all.length, 60, "no item was sent twice");
    assert.equal(new Set(all).size, 60);
    assert.ok(await host.kv.get(publishKey("gb")));
  });

  it("stops at its deadline when every window is unchanged, after one window", async () => {
    // Measured live: 3ds prepared 7,000 unchanged items in 25-item windows, 150 s into a 20 s
    // slice, because only a write let the deadline stop the loop.
    const { host, upserted } = recordingHost();
    await new Publisher(host, fakeStore(range(1, 1200))).publish("gb");
    upserted.length = 0;

    const cut = await new Publisher(host, fakeStore(range(1, 1200), NEXT)).publish("gb", { deadlineAt: Date.now() - 1 });
    assert.equal(cut.partial, true, "a past deadline stops an unchanged publish too");
    assert.equal(cut.written, 0);
    const done = await new Publisher(host, fakeStore(range(1, 1200), NEXT)).publish("gb");
    assert.equal(done.partial, false, "and the next call finishes it");
    assert.deepEqual(upserted, [], "with nothing upserted, since nothing changed");
  });

  it("resumes after a failed call from the last batch Ether accepted", async () => {
    const { host, upserted } = recordingHost();
    const upsert = host.kinds.upsert;
    let calls = 0;
    host.kinds.upsert = (kind: string, items: KindItemInput[]) => {
      calls += 1;
      if (calls === 2) throw new Error(LOCKED);
      return upsert(kind, items);
    };
    await assert.rejects(new Publisher(host, fakeStore(range(1, 60))).publish("gb"), /database is locked/);
    const recorded = [...((await new PublishedHashes(host).read("gb")) ?? []).values()];
    assert.equal(recorded.filter((hash) => hash !== "").length, 8, "the accepted batch is recorded");
    assert.equal(recorded.length, 16, "the failed one as neither written nor not");

    host.kinds.upsert = upsert;
    const before = upserted.flat().length;
    const resumed = await new Publisher(host, fakeStore(range(1, 60))).publish("gb");
    assert.equal(resumed.written, 52);
    assert.equal(upserted.flat().length - before, 52);
  });

  it("deletes what a cut-off attempt wrote once the platform no longer wants it", async () => {
    // A partial publish leaves items in the store that no publish record lists. If the next
    // generation drops them, only the hash record knows they are there.
    const { host } = recordingHost();
    await new Publisher(host, fakeStore(range(1, 60))).publish("gb", { deadlineAt: Date.now() - 1 });
    const result = await new Publisher(host, fakeStore(range(9, 60), NEXT)).publish("gb");
    assert.equal(result.removed, 8);
    assert.deepEqual(
      host.storedItems(KIND_KEY).map((item) => item.id).sort(),
      range(9, 60).map((game) => `game.gb.${game.id}`).sort(),
    );
  });
});
