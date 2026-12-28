// Publishing a platform a window at a time, against a host whose calls cost time (ADR-0027).
//
// Ether skips an item whose content hash matches what it holds and answers
// `{accepted, added, updated, unchanged}`. Upserts go 8 at a time, one of Ether's transactions; what
// varies with the time a call has is how many games it prepares.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { PUBLISH_WINDOW, PublishClock, Publisher, describePublish, planKey, publishKey, upsertCounts, windowFor, type PublishResult } from "../src/intake/publish.ts";
import { PublishedHashes } from "../src/intake/published-hashes.ts";
import { enabledKey } from "../src/sources/integrations.ts";
import {
  UPSERT_BATCH_ITEMS,
  batchEnd,
  batches,
  platformItems,
} from "../src/intake/items.ts";
import type { KindItemInput } from "../src/host.ts";
import type { IndexStore, PlatformMeta, StoredGame } from "../src/sources/store.ts";
import { CollectionIndexer, clearParsedBuckets } from "../src/providers/collections.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";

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
const NEXT = "2026-11-16T00:00:00Z";

function stored(id: number, title = `Game ${id}`): StoredGame {
  return {
    id,
    title,
    parts: [{ rom: `${title}.bin`, size: 1024, sha1: "a".repeat(30) + String(id).padStart(10, "0"), crc32: "11111111", region: "USA", revision: "" }],
  };
}

function range(from: number, to: number): StoredGame[] {
  return Array.from({ length: to - from + 1 }, (_, at) => stored(from + at));
}

function fakeStore(games: StoredGame[], builtAt = META.builtAt): IndexStore {
  const meta = { ...META, games: games.length, records: games.length, builtAt };
  return {
    writeSearch: async () => undefined,
    platform: async () => meta,
    games: async (_slug: string, offset: number, limit: number) => games.slice(offset, offset + limit),
    platforms: async () => [meta],
  } as unknown as IndexStore;
}

/**
 * A host whose every `kinds.upsert` and `kinds.delete` costs `cost(items)` ms on a fake clock, with
 * the calls recorded as `[start, end, size]`.
 */
function timedHost(options: { cost: (items: number, call: number) => number }) {
  const host = new MemoryHost();
  const clock = { t: 1_000_000 };
  const upserts: Array<{ start: number; end: number; size: number }> = [];
  const deletes: number[] = [];
  const upsert = host.kinds.upsert;
  const remove = host.kinds.delete;
  host.kinds.upsert = (kind: string, items: KindItemInput[]) => {
    const start = clock.t;
    clock.t += options.cost(items.length, upserts.length);
    upserts.push({ start, end: clock.t, size: items.length });
    return upsert(kind, items);
  };
  host.kinds.delete = (kind: string, ids: string[]) => {
    clock.t += options.cost(ids.length, deletes.length);
    deletes.push(ids.length);
    return remove(kind, ids);
  };
  const now = (): number => clock.t;
  return { host, clock, upserts, deletes, now };
}

describe("reading the host's upsert answer", () => {
  it("takes the counts Ether reports", () => {
    assert.deepEqual(upsertCounts({ accepted: 25, added: 3, updated: 20, unchanged: 2 }), { added: 3, updated: 20, unchanged: 2 });
  });
});

describe("the calls a publish makes", () => {
  it("send 8 items each, whatever a call costs", async () => {
    for (const perItem of [0.25, 242]) {
      const { host, upserts, now } = timedHost({ cost: (items) => items * perItem });
      const result = await new Publisher(host, fakeStore(range(1, 100)), { now }).publish("gb");
      assert.deepEqual(upserts.map((call) => call.size), [...Array<number>(12).fill(UPSERT_BATCH_ITEMS), 4]);
      assert.deepEqual(result.reported, { added: 100, updated: 0, unchanged: 0 });
    }
  });

  it("still sends only what changed: Ether's own skip is the fallback, not the plan", async () => {
    // The plugin's hash leaves `index` out and Ether's does not, so a game inserted near the top
    // would otherwise make Ether rewrite every later item; and each call also costs Ether a read of
    // every item sent and a journal row of them, unchanged or not.
    const { host, upserts } = timedHost({ cost: (items) => items / 4 });
    await new Publisher(host, fakeStore(range(2, 300))).publish("gb");
    upserts.length = 0;
    const result = await new Publisher(host, fakeStore(range(1, 300), NEXT)).publish("gb");
    assert.equal(result.written, 1, "only the inserted game, though every later index moved");
    assert.deepEqual(upserts.map((call) => call.size), [1]);
    assert.deepEqual(result.reported, { added: 1, updated: 0, unchanged: 0 });
    assert.equal(describePublish(result), "300 items, 1 changed (Ether added 1, rewrote 0, found 0 already current)");
  });

  it("reports items Ether found unchanged, when our record was lost", async () => {
    const { host } = timedHost({ cost: () => 1 });
    await new Publisher(host, fakeStore(range(1, 60))).publish("gb");
    await new PublishedHashes(host).clear("gb");
    const result = await new Publisher(host, fakeStore(range(1, 60), NEXT)).publish("gb");
    assert.equal(result.written, 60, "no record: everything is sent, as on v0.3.16");
    assert.deepEqual(result.reported, { added: 0, updated: 0, unchanged: 60 });
  });

  it("end inside the deadline less the reserve, and a resumption sends each remaining item once", async () => {
    const { host, upserts, now, clock } = timedHost({ cost: (items) => items * 20 });
    const deadlineAt = clock.t + 6_000;
    const cut = await new Publisher(host, fakeStore(range(1, 400)), { now }).publish("gb", { deadlineAt });
    assert.equal(cut.partial, true);
    assert.ok(upserts.length > 1);
    assert.ok(upserts.every((call) => call.end + 2_000 <= deadlineAt), JSON.stringify(upserts));

    const done = await new Publisher(host, fakeStore(range(1, 400)), { now }).publish("gb");
    assert.equal(done.partial, false);
    assert.equal(cut.written + done.written, 400);
  });

  it("delete 25 at a time: an Ether delete is one transaction", async () => {
    const { host, deletes } = timedHost({ cost: () => 1 });
    await new Publisher(host, fakeStore(range(1, 120))).publish("gb");
    await new Publisher(host, fakeStore([], NEXT)).publish("gb");
    assert.deepEqual(deletes, [25, 25, 25, 25, 20]);
  });
});

describe("cutting batches", () => {
  it("cuts a fixed size into exactly the batches `batches` does", () => {
    const items = platformItems({ ...META, games: 60 }, range(1, 60));
    assert.equal(batchEnd(items, 0, 25), 25);
    assert.equal(batchEnd(items, 50, 25), 60);
    assert.equal(batchEnd(items, 0, 25, 1), 1, "always at least one item");
    assert.deepEqual(batches(items, undefined, 25).map((part) => part.length), [25, 25, 10]);
    assert.deepEqual(batches(items, 1).map((part) => part.length), Array(60).fill(1));
  });

  it("predicts a call by the slowest cost per item so far", () => {
    let t = 0;
    const clock = new PublishClock(10_000, () => t);
    clock.took(500, 25);
    clock.took(800, 100);
    assert.equal(clock.predict(200), 4_000, "20 ms an item, the slower of the two");
    t = 4_001;
    assert.equal(clock.mustStop(100), false);
    assert.equal(clock.mustStop(200), true);
  });
});

describe("describing a publish", () => {
  const base: PublishResult = { slug: "gb", items: 60, written: 60, batches: 3, removed: 0, unchanged: false, partial: false };
  it("words a publish with no counts plainly", () => {
    assert.equal(describePublish({ ...base, unchanged: true, items: 0, written: 0 }), "already current");
    assert.equal(describePublish(base), "60 items");
    assert.equal(describePublish({ ...base, written: 2 }), "60 items, 2 changed");
    assert.equal(describePublish({ ...base, written: 25, partial: true }), "25 of 60 items written, the rest resume in maintenance");
  });

  it("adds what Ether did when it says", () => {
    const reported = { added: 1, updated: 20, unchanged: 4 };
    assert.equal(
      describePublish({ ...base, written: 25, partial: true, reported }),
      "25 of 60 items written (Ether added 1, rewrote 20, found 4 already current), the rest resume in maintenance",
    );
  });
});

describe("a large platform, published a window at a time", () => {
  // Measured live: preparing 3DS's 9,389 items took 227 s, and every 20 s slice did it all again to
  // write one batch. Now the selection is made once into a plan and each call walks it from a cursor.
  function countingStore(games: StoredGame[]) {
    const reads: Array<[number, number]> = [];
    const store = fakeStore(games);
    const inner = store.games.bind(store);
    store.games = async (slug: string, offset: number, limit: number) => {
      reads.push([offset, limit]);
      return inner(slug, offset, limit);
    };
    return { store, reads };
  }

  it("resumes from its cursor, reading only the next window rather than every game", async () => {
    const games = range(1, PUBLISH_WINDOW * 3);
    const { host, upserts, now, clock } = timedHost({ cost: (items) => items * 40 });
    const { store, reads } = countingStore(games);
    // Time for about one window's worth of 25-item calls.
    const first = await new Publisher(host, store, { now }).publish("gb", { deadlineAt: clock.t + 22_000 });
    assert.equal(first.partial, true);
    assert.ok(await host.kv.get(planKey("gb")), "the plan is stored");
    const writtenFirst = upserts.reduce((sum, call) => sum + call.size, 0);

    reads.length = 0;
    const second = await new Publisher(host, store, { now }).publish("gb", { deadlineAt: clock.t + 22_000 });
    assert.equal(second.partial, true);
    assert.ok(reads.every(([, limit]) => limit <= PUBLISH_WINDOW), `no whole-platform read: ${JSON.stringify(reads)}`);
    assert.ok(upserts.reduce((sum, call) => sum + call.size, 0) > writtenFirst, "and it moved on");
  });

  it("finishes, removes what left, records the publish and keeps the plan finished", async () => {
    const { host, now } = timedHost({ cost: () => 1 });
    const store = fakeStore(range(1, PUBLISH_WINDOW * 2 + 7));
    for (let i = 0; i < 10; i++) {
      const result = await new Publisher(host, store, { now }).publish("gb");
      if (!result.partial) break;
    }
    assert.notEqual(await host.kv.get(planKey("gb")), null, "kept for the next cover-source change");
    assert.equal(Number(await host.kv.get(`${planKey("gb")}:at`)), PUBLISH_WINDOW * 2 + 7, "its cursor at the end");
    const again = await new Publisher(host, store, { now }).publish("gb");
    assert.equal(again.unchanged, true, "published whole: the next call finds nothing to do");
  });
});

describe("a pass that reached its end but could not record it", () => {
  // Measured live 2026-11-23: turning 1G1R on left 3DS 3,887 releases to remove. Each pass's last
  // window used the call's time, the removals were cut off, and the next call threw the finished plan
  // away, re-read all 9,389 games and started a new pass at 0: 3DS looped for hours, and no other
  // platform was republished or re-imported.
  it("goes straight to the removals and the record, without re-reading every game", async () => {
    const { host, now } = timedHost({ cost: () => 1 });
    const games = range(1, PUBLISH_WINDOW * 2);
    const store = fakeStore(games);
    for (let i = 0; i < 10; i++) if (!(await new Publisher(host, store, { now }).publish("gb")).partial) break;
    // As if the removals of a finished pass were cut off: the record still names items to remove and
    // describes an older selection, while the plan's cursor is at its end.
    const record = JSON.parse((await host.kv.get(publishKey("gb")))!) as { ids: string[]; selection: string };
    record.ids = [...record.ids, "game.gb.999990", "game.gb.999991"];
    record.selection = "an older choice";
    await host.kv.put(publishKey("gb"), JSON.stringify(record));
    let wholeLoads = 0;
    const counting = { ...store, games: async (slug: string, offset: number, limit: number) => {
      if (offset === 0 && limit >= games.length) wholeLoads += 1;
      return await store.games(slug, offset, limit);
    } } as typeof store;
    const result = await new Publisher(host, counting, { now }).publish("gb");
    assert.equal(wholeLoads, 0, "the finished plan was kept, not rebuilt from every game");
    assert.equal(result.partial, false);
    assert.equal(result.removed, 2);
    const after = JSON.parse((await host.kv.get(publishKey("gb")))!) as { ids: string[]; selection: string };
    assert.equal(after.ids.length, games.length);
    assert.notEqual(after.selection, "an older choice", "the record is current");
  });
});

describe("a 1G1R window, whose games have gaps between them", () => {
  // Measured live 2026-11-23: a 25-game Dreamcast window under 1G1R took 109 s to read, because each
  // run of adjacent positions was its own read, and every read decodes the whole 256-game shard.
  it("reads its games in one go, not once per run", async () => {
    const games: StoredGame[] = [];
    for (let n = 1; n <= 60; n += 1) {
      games.push(stored(2 * n, `Game ${n} (USA)`));
      games.push(stored(2 * n + 1, `Game ${n} (Japan)`));
    }
    const { host, now } = timedHost({ cost: () => 1 });
    host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: ["USA"] });
    const base = fakeStore(games);
    const reads: Array<[number, number]> = [];
    const store = { ...base, games: async (slug: string, offset: number, limit: number) => {
      reads.push([offset, limit]);
      return await base.games(slug, offset, limit);
    } } as typeof base;
    await new Publisher(host, store, { now }).publish("gb");
    const windowReads = reads.filter(([, limit]) => limit < games.length);
    assert.ok(windowReads.length > 0, "the window read its games");
    assert.ok(windowReads.length <= 2, `one read per window, not one per run: ${JSON.stringify(windowReads)}`);
  });
});

describe("a cover-source change", () => {
  // Measured live: keying the plan on the cover source made a cover change reload every game of every
  // platform in one call (Amiga: 58,761 games, 54.7 s, in a 20 s slice).
  it("keeps the plan and starts its cursor again, without loading every game", async () => {
    const { host, now } = timedHost({ cost: () => 1 });
    const games = range(1, PUBLISH_WINDOW * 3);
    const store = fakeStore(games);
    // Published with box art off, then turned on: the cover source moves.
    host.settings.get = () => ({ [enabledKey("libretro-art")]: false });
    for (let i = 0; i < 10; i++) if (!(await new Publisher(host, store, { now }).publish("gb")).partial) break;
    host.settings.get = () => ({});
    // A plan rebuild loads every game before any window; the pass's end (search text, on this older
    // store layout) may load them again, which is not what this is about.
    let wholeLoads = 0;
    let windows = 0;
    const counting = { ...store, games: async (slug: string, offset: number, limit: number) => {
      if (offset === 0 && limit >= games.length && windows === 0) wholeLoads += 1;
      else windows += 1;
      return await store.games(slug, offset, limit);
    } } as typeof store;
    const result = await new Publisher(host, counting, { now }).publish("gb");
    assert.equal(wholeLoads, 0, "the plan was reused");
    assert.ok(windows > 0 && !result.unchanged, "the pass ran again for the moved cover source");
  });

});

describe("a window cut short", () => {
  // Measured live: preparing a 500-game window took 18 s of a 20 s slice; the slice wrote one batch,
  // and the next one started the same window again, so the platform moved 25 items a call.
  it("still moves the cursor past what it wrote", async () => {
    const { host, upserts, now, clock } = timedHost({ cost: () => 1_000 });
    const store = fakeStore(range(1, PUBLISH_WINDOW * 2));
    const first = await new Publisher(host, store, { now }).publish("gb", { deadlineAt: clock.t + 3_000 });
    assert.equal(first.partial, true);
    assert.equal(first.written, 8);
    const at = Number(await host.kv.get("pubplan:v1:gb:at"));
    assert.equal(at, 8, "past the 8 written, not back at the window's start");
    upserts.length = 0;
    await new Publisher(host, store, { now }).publish("gb", { deadlineAt: clock.t + 3_000 });
    assert.equal(Number(await host.kv.get("pubplan:v1:gb:at")), 16, "and on from there");
  });

  it("is sized to half the time left at the cost a game took last time", () => {
    assert.equal(windowFor(null, 10), PUBLISH_WINDOW, "no deadline: a whole window");
    assert.equal(windowFor(10_000, null), 24, "nothing measured yet: one batch, to measure it");
    assert.equal(windowFor(10_000, 40), 120, "whole calls of eight");
    assert.equal(windowFor(1_000, 40), 24, "never below one batch");
    assert.equal(windowFor(600_000, 1), PUBLISH_WINDOW, "never above a window");
  });
});

describe("a platform's first windows", () => {
  /** A store whose every read moves the clock by `ms` a game. */
  const slow = (games: StoredGame[], clock: { t: number }, ms: number) => {
    const base = fakeStore(games);
    const reads: number[] = [];
    const store = { ...base, games: async (slug: string, offset: number, limit: number) => {
      if (limit < games.length) {
        reads.push(limit);
        clock.t += ms * limit;
      }
      return await base.games(slug, offset, limit);
    } } as typeof base;
    return { store, reads };
  };

  // Measured live 2026-12-23: with nothing measured, C64's first window was 500 games and took 23 s.
  it("measure with one batch, count the read, and keep to the deadline", async () => {
    const { host, now, clock } = timedHost({ cost: () => 1 });
    const { store, reads } = slow(range(1, PUBLISH_WINDOW * 2), clock, 40);
    const began = clock.t;
    const result = await new Publisher(host, store, { now }).publish("gb", { deadlineAt: began + 20_000 });
    assert.equal(result.partial, true);
    assert.equal(reads[0], 24);
    assert.ok(reads.length > 1 && reads[1]! > 24, `and then larger ones: ${reads}`);
    assert.ok(Number(await host.kv.get("pubplan:v1:gb:ms")) >= 40, "the read is part of a game's cost");
    assert.ok(clock.t - began <= 20_000, `within the deadline: ${clock.t - began} ms`);
  });

  it("wait for the next call when choosing one release per game took this one's time", async () => {
    const { host, upserts, now, clock } = timedHost({ cost: () => 1 });
    host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: ["USA"] });
    const store = fakeStore(range(1, 60));
    for (let calls = 0; (await host.kv.get(planKey("gb"))) === null; calls += 1) {
      assert.ok(calls < 5, "the plan is made within a few calls");
      const choosing = await new Publisher(host, store, { now }).publish("gb", { deadlineAt: clock.t });
      assert.equal(choosing.partial, true);
      assert.equal(upserts.length, 0, "a call that chooses writes nothing");
    }
    const second = await new Publisher(host, store, { now }).publish("gb", { deadlineAt: clock.t });
    assert.ok(second.written >= 8, "a call that finds the plan made always gets on with it");
  });
});

describe("a 1G1R plan worked out in pieces", () => {
  // Measured live 2026-12-05: a plan's 1G1R in one call took Amiga 216 s and 3DS 23 s, the slice's
  // lease held throughout (docs/audits/2026-12-05-maintenance-overruns.md).
  function twoRegions(count: number): StoredGame[] {
    const games: StoredGame[] = [];
    for (let n = 1; n <= count; n += 1) {
      games.push(stored(2 * n, `Game ${n} (Japan)`));
      games.push(stored(2 * n + 1, `Game ${n} (USA)`));
    }
    return games;
  }

  it("stops at the deadline between pieces, and ends with the plan one call makes", async () => {
    const games = twoRegions(1_250); // 2,500 games: ten steps
    const settings = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: ["USA"] });

    const whole = timedHost({ cost: () => 1 });
    whole.host.settings.get = settings;
    const once = await new Publisher(whole.host, fakeStore(games), { now: whole.now }).publish("gb");
    assert.equal(once.partial, false);

    // Each step (a shard of 256 games) costs 1 s on the clock; a call has 7 s.
    const { host, now, clock } = timedHost({ cost: () => 1 });
    host.settings.get = settings;
    const base = fakeStore(games);
    const store = { ...base, games: async (slug: string, offset: number, limit: number) => {
      if (limit === 256) clock.t += 1_000;
      return await base.games(slug, offset, limit);
    } } as typeof base;
    const first = await new Publisher(host, store, { now }).publish("gb", { deadlineAt: clock.t + 7_000 });
    assert.equal(first.partial, true);
    assert.equal(first.written, 0, "nothing is published before the plan is made");
    let calls = 1;
    for (let result = first; result.partial && calls < 20; calls += 1) {
      result = await new Publisher(host, store, { now }).publish("gb", { deadlineAt: clock.t + 7_000 });
    }
    assert.ok(calls >= 3, `in pieces across calls, not one: ${calls}`);
    const ids = (raw: string | null) => (JSON.parse(raw!) as { ids: string[] }).ids;
    assert.deepEqual(ids(await host.kv.get(publishKey("gb"))), ids(await whole.host.kv.get(publishKey("gb"))));
    assert.equal(ids(await host.kv.get(publishKey("gb"))).length, 1_250, "one release per game");
    assert.equal(await host.kv.get(`${planKey("gb")}:build`), null, "the pieces' record goes once the plan is made");
  });

  it("starts again from the first game when the inputs move between calls", async () => {
    const games = twoRegions(1_250);
    const { host, now, clock } = timedHost({ cost: () => 1 });
    host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: ["USA"] });
    const counting = (builtAt: string) => {
      const base = fakeStore(games, builtAt);
      const reads: number[] = [];
      return { reads, store: { ...base, games: async (slug: string, offset: number, limit: number) => {
        if (limit === 256) {
          reads.push(offset);
          clock.t += 3_000;
        }
        return await base.games(slug, offset, limit);
      } } as typeof base };
    };
    const before = counting(META.builtAt);
    await new Publisher(host, before.store, { now }).publish("gb", { deadlineAt: clock.t + 7_000 });
    assert.deepEqual(before.reads, [0]);
    const after = counting(NEXT); // re-imported meanwhile
    await new Publisher(host, after.store, { now }).publish("gb", { deadlineAt: clock.t + 7_000 });
    assert.deepEqual(after.reads, [0], "a record made from another import is not resumed");
  });

  it("is made once for the same games, however often the catalogue is built", async () => {
    const all = twoRegions(600);
    const { host, now } = timedHost({ cost: () => 1 });
    host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: ["USA"] });
    let chosen = 0;
    const store = (builtAt: string, hash: string, games = all): IndexStore => {
      const base = fakeStore(games, builtAt);
      return {
        ...base,
        platform: async (slug: string) => ({ ...(await base.platform(slug))!, blob: { ref: `blob:${hash.repeat(64)}`, bytes: 1 } }),
        games: async (slug: string, offset: number, limit: number) => {
          if (limit === 256 && offset === 0) chosen += 1;
          return await base.games(slug, offset, limit);
        },
      } as unknown as IndexStore;
    };
    const run = async (from: IndexStore) => await new Publisher(host, from, { now }).publish("gb");
    const first = await run(store(META.builtAt, "a"));
    assert.equal(chosen, 1);
    const published = async () => JSON.parse((await host.kv.get(publishKey("gb")))!) as { ids: string[]; builtAt: string };
    const { ids } = await published();

    // Only the metadata moved: every item is compared again, and the choice is the one already made.
    const next = await run(store(NEXT, "a"));
    assert.equal(chosen, 1, "no game is chosen again");
    assert.equal(next.items, first.items);
    assert.equal(next.written, 0);
    assert.deepEqual([(await published()).builtAt, (await published()).ids], [NEXT, ids]);
    await run(store(NEXT, "a"));
    assert.equal(chosen, 1, "nor to say nothing moved");

    // What is published already needs no choice, one kept or not.
    await host.kv.delete(planKey("gb"));
    assert.equal((await run(store(NEXT, "a"))).unchanged, true);
    assert.equal(chosen, 1, "nothing is chosen for a platform that is current");

    // Other games are chosen from again.
    await run(store("2026-11-17T00:00:00Z", "b", twoRegions(601)));
    assert.equal(chosen, 2);
    assert.equal((await published()).ids.length, ids.length + 1);
  });
});

describe("a 1G1R choice the set index holds no copy of", () => {
  // Live, 2026-12-18: NES listed `Galaxian (World) (Rev 1) (Evercade)`, which no set holds, over a
  // release one does; and asked one at a time, 3DS's 1,759 questions took 53 s in one call.
  function games(count: number): StoredGame[] {
    const out: StoredGame[] = [];
    for (let n = 1; n <= count; n += 1) {
      out.push(stored(2 * n, `Game ${n} (USA)`));
      out.push(stored(2 * n + 1, `Game ${n} (Europe)`));
    }
    return out;
  }
  async function indexed(host: MemoryHost, count: number): Promise<void> {
    clearParsedBuckets();
    // Every even game's Europe release is in a set; no USA release is.
    const files = Array.from({ length: count }, (_, at) => at + 1)
      .filter((n) => n % 2 === 0)
      .map((n) => ({ name: `Game ${n} (Europe).zip`, size: 500 }));
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gb", [{ identifier: "nointro-gb", files }] as never);
  }
  const settings = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: ["USA", "Europe"] });
  const titles = async (host: MemoryHost, all: StoredGame[]) => {
    const ids = (JSON.parse((await host.kv.get(publishKey("gb")))!) as { ids: string[] }).ids;
    return all.filter((game) => ids.includes(`game.gb.${game.id}`)).map((game) => game.title);
  };

  it("lists the sibling it holds, asked in pieces across calls, as one call would", async () => {
    const count = 450;
    const all = games(count);
    const whole = timedHost({ cost: () => 1 });
    whole.host.settings.get = settings;
    await indexed(whole.host, count);
    await new Publisher(whole.host, fakeStore(all), { now: whole.now }).publish("gb");
    const once = await titles(whole.host, all);
    assert.equal(once.length, count);
    assert.ok(once.includes("Game 2 (Europe)") && once.includes("Game 1 (USA)"), "held Europe for even games, USA kept for odd");
    assert.equal(once.filter((title) => title.endsWith("(Europe)")).length, count / 2);

    // Every look at the clock costs 40 ms and a call has 1 s before its reserve: live, C64's calls each
    // made the whole index a set again, 20 s, to answer 200 releases (2026-12-23).
    const { host, clock } = timedHost({ cost: () => 1 });
    host.settings.get = settings;
    await indexed(host, count);
    const lines: string[] = [];
    const log = console.log;
    console.log = (line: unknown) => void lines.push(String(line));
    let calls = 0;
    try {
      for (let result: PublishResult | null = null; (result === null || result.partial) && calls < 400; calls += 1) {
        clearParsedBuckets();
        result = await new Publisher(host, fakeStore(all), { now: () => (clock.t += 40) }).publish("gb", { deadlineAt: clock.t + 3_000 });
      }
    } finally {
      console.log = log;
    }
    assert.ok(calls >= 3 && calls < 400, `in pieces, and finished: ${calls}`);
    assert.deepEqual(await titles(host, all), once);
    assert.deepEqual((await host.kv.list("pubplan:v2:gb")), [], "the pieces and answers go once the plan is made");
  });

  it("is finished by calls that have no time left at all, each getting further", async () => {
    const count = 450;
    const all = games(count);
    const { host, clock } = timedHost({ cost: () => 1 });
    host.settings.get = settings;
    await indexed(host, count);
    let calls = 0;
    for (let result: PublishResult | null = null; (result === null || result.partial) && calls < 400; calls += 1) {
      result = await new Publisher(host, fakeStore(all), { now: () => (clock.t += 1) }).publish("gb", { deadlineAt: clock.t });
    }
    assert.ok(calls < 400, `finished in ${calls} calls`);
    const listed = await titles(host, all);
    assert.equal(listed.filter((title) => title.endsWith("(Europe)")).length, count / 2);
  });
});
