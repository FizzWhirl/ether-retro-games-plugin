// The index store's blob layout (ADR-0024): the bulk in the cache, read by range; ids and pointers
// in KV, within a budget; an evicted blob noticed and re-imported.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { IndexCatalogue } from "../src/index-catalogue.ts";
import { readPlatformState, reimportWork, type Wanted } from "../src/intake/platform-state.ts";
import { packRecords } from "../src/packed.ts";
import { base64Encode } from "../src/sources/bytes.ts";
import { packGames } from "../src/sources/games-codec.ts";
import { assignIds } from "../src/sources/ids.ts";
import type { IngestStatus } from "../src/sources/ingest.ts";
import {
  FENCE_ENTRIES,
  INDEX_KV_BUDGET_BYTES,
  IndexBudgetExceeded,
  IndexStore,
  KEY_PREFIX,
  TAKEN_KEY,
  type StoredGame,
} from "../src/sources/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

/** A deterministic 40-hex SHA-1 for record `n` of `slug`; `prefix` forces the first eight digits. */
function sha(slug: string, n: number, prefix?: string): string {
  let h = 2166136261 ^ n;
  let out = "";
  const seed = `${slug}:${n}`;
  for (let i = 0; out.length < 40; i += 1) {
    h = Math.imul(h ^ seed.charCodeAt(i % seed.length), 16777619) >>> 0;
    out += h.toString(16).padStart(8, "0");
  }
  out = out.slice(0, 40);
  return prefix === undefined ? out : prefix + out.slice(8);
}

/** `count` games, each with `parts` parts, ids from `firstId`. */
function gamesOf(slug: string, count: number, parts = 1, firstId = 1000): StoredGame[] {
  const out: StoredGame[] = [];
  let record = 0;
  for (let g = 0; g < count; g += 1) {
    const title = `${slug} Game ${g} (USA)`;
    out.push({
      id: firstId + g,
      title,
      parts: Array.from({ length: parts }, (_, p) => {
        const n = record++;
        return {
          rom: `${title} (Disc ${p + 1}).bin`,
          size: 1000 + n,
          sha1: sha(slug, n),
          crc32: (Math.imul(n + 1, 2654435761) >>> 0).toString(16).padStart(8, "0"),
          region: "USA",
          revision: "",
        };
      }),
    });
  }
  return out;
}

async function write(store: IndexStore, slug: string, games: StoredGame[]): Promise<void> {
  const packed = packRecords(games.flatMap((game) => game.parts.map((part) => ({ sha1: part.sha1, crc32: part.crc32, size: part.size }))));
  await store.writePlatform(
    {
      slug,
      label: slug.toUpperCase(),
      games: games.length,
      records: games.reduce((sum, game) => sum + game.parts.length, 0),
      source: { url: `https://example.test/${slug}.xml`, authority: "test", license: "test", header: slug },
      rejected: 0,
    },
    packed.sha1,
    packed.crc32,
    games,
    games.map((game) => game.id),
  );
}

/** A host whose `cache.read` calls and bytes are counted. */
function countingHost(): MemoryHost & { reads: number; bytesRead: number } {
  const host = new MemoryHost() as MemoryHost & { reads: number; bytesRead: number };
  host.reads = 0;
  host.bytesRead = 0;
  const read = host.cache.read!.bind(host.cache);
  host.cache.read = (ref, range) => {
    host.reads += 1;
    host.bytesRead += range.length;
    return read(ref, range);
  };
  return host;
}

describe("the blob layout", () => {
  it("keeps only pointers and ids in KV", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    await write(store, "gb", gamesOf("gb", 3000, 2));
    const keys = (await host.kv.list(`${KEY_PREFIX}:`)).sort();
    assert.deepEqual(keys, [`${KEY_PREFIX}:gb:meta`, `${KEY_PREFIX}:meta`, TAKEN_KEY]);
    const { bytes } = await store.kvBytes();
    // 3,000 games and 6,000 records: the legacy layout held ~400 KiB here.
    assert.ok(bytes < 40 * 1024, `the index holds ${bytes} bytes of KV`);
  });

  it("answers every hash, and a miss, from one range of the table", async () => {
    const host = countingHost();
    const store = new IndexStore(host.kv, host);
    const games = gamesOf("snes", 2000, 3);
    await write(store, "snes", games);
    for (const index of [0, 1, 383, 384, 999, 1999]) {
      const game = games[index]!;
      for (const part of game.parts) {
        const before = host.bytesRead;
        const hit = await store.bySha1(part.sha1);
        assert.equal(hit?.slug, "snes");
        assert.equal(hit?.gameId, index);
        assert.deepEqual(hit?.part, part);
        // Two table chunks at most, a roster chunk and one 256-game shard: never the whole table.
        assert.ok(host.bytesRead - before < 2 * 14336 + 2056 + 64 * 1024, `read ${host.bytesRead - before} bytes`);
        const crc = await store.byCrc32(part.crc32, part.size!);
        assert.equal(crc?.gameId, index);
        assert.equal(await store.byCrc32(part.crc32, part.size! + 1), null, "a size mismatch is not identity");
      }
    }
    assert.equal(await store.bySha1("0".repeat(40)), null);
    assert.equal(await store.bySha1("f".repeat(40)), null);
    assert.equal(await store.bySha1("not a hash"), null);
  });

  it("finds keys that share their first four bytes across a fence", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    // Enough records for several chunks, with a run of one prefix far longer than a chunk.
    const games = gamesOf("nes", 3 * FENCE_ENTRIES, 1);
    for (let i = 0; i < FENCE_ENTRIES + 10; i += 1) games[i]!.parts[0]!.sha1 = sha("nes", i, "80000000");
    await write(store, "nes", games);
    for (let i = 0; i < games.length; i += 37) {
      const hit = await store.bySha1(games[i]!.parts[0]!.sha1);
      assert.equal(hit?.gameId, i, `game ${i}`);
    }
    assert.equal(await store.bySha1(sha("nes", 999_999, "80000000")), null);
  });

  it("reads games, pages, titles and ids", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    const games = gamesOf("md", 700, 1, 50_000);
    games[3]!.title = "Zoë's Ångström Adventure (Europe)";
    await write(store, "md", games);
    assert.deepEqual(await store.game("md", 600), games[600]);
    assert.equal(await store.game("md", 700), null);
    const page = await store.games("md", 250, 300);
    assert.deepEqual(page.map((game) => game.id), games.slice(250, 550).map((game) => game.id));
    assert.equal((await store.games("md", 0, 10_000)).length, 700);
    assert.deepEqual(await store.matches("md", "ångström"), [games[3]!.id]);
    assert.deepEqual(await store.matches("md", "game 69"), [69, 690, 691, 692, 693, 694, 695, 696, 697, 698, 699].map((i) => games[i]!.id));
    assert.deepEqual((await store.gameById("md", games[42]!.id))?.title, games[42]!.title);
    assert.deepEqual(await store.locate(games[123]!.id), { slug: "md", gameId: 123 });
    assert.deepEqual(await store.ids("md"), games.map((game) => game.id));
  });
});

describe("a title search", () => {
  it("lists the games it matched", async () => {
    // `matches` answers ids and the catalogue loaded each with `game`, which takes a position, so
    // an indexed search listed nothing on a real store; the test double took ids and hid it.
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    const games = gamesOf("gb", 40, 1, 1_855_669_000);
    await write(store, "gb", games);
    const page = await new IndexCatalogue(store).page({ search: "game 3", offset: 0, limit: 50 });
    assert.equal(page.total, 11);
    assert.equal(page.items.length, 11);
  });
});

describe("ids taken elsewhere", () => {
  it("are read from one record and exclude the importing platform", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    await write(store, "gb", gamesOf("gb", 10, 1, 100));
    await write(store, "gba", gamesOf("gba", 10, 1, 200));
    const held = await store.idsHeldElsewhere("gb");
    assert.equal(held.size, 10);
    assert.ok(held.has(205) && !held.has(105));
    // A base another platform holds is not issued: the game takes a suffix instead.
    const base = assignIds("gba", [{ title: "Clash", digest: "" }])[0]!;
    const [id] = assignIds("gba", [{ title: "Clash", digest: "" }], { has: (value) => value === base });
    assert.notEqual(id, base);
  });

  it("do not read a platform in the layout before the blob one: it counts as absent, to be imported again", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    await host.kv.put(`${KEY_PREFIX}:nes:meta`, JSON.stringify({ slug: "nes", label: "NES", games: 1, records: 1, shaShards: 0, crcShards: 0, gameShards: 1, idBuckets: [0], builtAt: "2026-01-01T00:00:00Z", rejected: 0, source: { url: "", authority: "", license: "", header: "" } }));
    await host.kv.put(`${KEY_PREFIX}:nes:id:0`, JSON.stringify({ "777": 0 }));
    await host.kv.put(`${KEY_PREFIX}:meta`, JSON.stringify({ version: 1, builtAt: "", platforms: { nes: { games: 1, records: 1, builtAt: "2026-01-01T00:00:00Z", buckets: [0] } } }));
    await write(store, "gb", gamesOf("gb", 3, 1, 100));
    assert.equal(await store.platform("nes"), null);
    assert.equal(await store.locate(777), null);
    assert.deepEqual(await store.locate(101), { slug: "gb", gameId: 1 });
  });

  it("survive an id record that holds another revision", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    await write(store, "gb", gamesOf("gb", 5, 1, 100));
    await write(store, "gba", gamesOf("gba", 5, 1, 200));
    // As if two imports' writes crossed: the record lost one platform and holds a stale run of the other.
    await host.kv.put(TAKEN_KEY, JSON.stringify({ version: 1, platforms: { gb: { builtAt: "2000-01-01T00:00:00Z", ids: base64Encode(new Uint8Array(4)) } } }));
    const fresh = new IndexStore(host.kv, host);
    assert.deepEqual(await fresh.locate(203), { slug: "gba", gameId: 3 });
    assert.deepEqual(await fresh.locate(102), { slug: "gb", gameId: 2 });
    assert.ok((await fresh.idsHeldElsewhere("gba")).has(104));
    await fresh.reconcile(["gb", "gba"]);
    const repaired = JSON.parse((await host.kv.get(TAKEN_KEY))!) as { platforms: Record<string, unknown> };
    assert.deepEqual(Object.keys(repaired.platforms).sort(), ["gb", "gba"]);
  });
});

describe("an evicted index blob", () => {
  const wanted: Wanted = {
    now: Date.now(),
    shape: "s",
    selection: "x",
    archiveAccount: false,
    art: "a",
    format: 1,
      dumps: true,
    failedRetryMs: 0,
    freshnessMs: 0,
    indexRefreshMs: 0,
  };
  const status: IngestStatus = {
    running: false,
    startedAt: "",
    updatedAt: "",
    platforms: { gb: { state: "ingested" } },
    done: 1,
    total: 1,
    games: 0,
    records: 0,
  };

  it("answers nothing, marks the platform lost, and maintenance re-imports it", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    const games = gamesOf("gb", 20);
    await write(store, "gb", games);
    const meta = (await store.platform("gb"))!;
    const state = await readPlatformState(host, store, status, { slug: "gb" });
    assert.equal(state.meta?.lost, undefined);
    assert.equal(reimportWork(state, { ...wanted, format: meta.format ?? 0 }), null, "a readable current platform is left alone");

    host.evict();
    assert.equal(await store.bySha1(games[4]!.parts[0]!.sha1), null);
    assert.ok(await store.lost("gb"));
    assert.equal(await store.probe("gb"), false);
    const after = await readPlatformState(host, store, status, { slug: "gb" });
    assert.equal(after.meta?.lost, true);
    assert.equal(reimportWork(after, { ...wanted, format: meta.format ?? 0 }), "reimport");

    // The re-import writes a new blob and clears the mark.
    await write(store, "gb", games);
    assert.equal(await store.lost("gb"), false);
    assert.equal((await store.bySha1(games[4]!.parts[0]!.sha1))?.gameId, 4);
  });

  it("is not assumed from a read that failed while the blob is still there", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    const games = gamesOf("gb", 20);
    await write(store, "gb", games);
    const read = host.cache.read!.bind(host.cache);
    let failures = 1;
    host.cache.read = (ref, range) => {
      if (range.length > 1 && failures-- > 0) throw new Error("plugins: deadline exceeded");
      return read(ref, range);
    };
    assert.equal(await store.bySha1(games[4]!.parts[0]!.sha1), null, "this lookup could not answer");
    assert.equal(await store.lost("gb"), false, "but the platform is not marked lost");
    assert.equal((await store.bySha1(games[4]!.parts[0]!.sha1))?.gameId, 4);
  });

  it("is noticed by a probe before any lookup", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    await write(store, "gb", gamesOf("gb", 5));
    host.evict();
    const state = await readPlatformState(host, store, status, { slug: "gb" });
    assert.equal(state.meta?.lost, true);
    assert.ok(await store.lost("gb"));
  });
});

describe("the KV budget", () => {
  it("refuses an import that would cross it, before deleting or writing anything", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    await write(store, "gb", gamesOf("gb", 5, 1, 100));
    // Another platform already accounts for nearly the whole budget.
    const index = JSON.parse((await host.kv.get(`${KEY_PREFIX}:meta`))!) as { platforms: Record<string, { kv?: number }> };
    index.platforms.gb!.kv = INDEX_KV_BUDGET_BYTES - 1024;
    await host.kv.put(`${KEY_PREFIX}:meta`, JSON.stringify(index));
    await host.kv.put(`${KEY_PREFIX}:nes:g:0`, packGames(gamesOf("nes", 1)));
    await assert.rejects(write(store, "nes", gamesOf("nes", 50, 1, 500)), IndexBudgetExceeded);
    assert.equal(await store.platform("nes"), null, "nothing was written");
    assert.notEqual(await host.kv.get(`${KEY_PREFIX}:nes:g:0`), null, "nothing was deleted");
  });

  it("is respected by a full catalogue's worth of platforms", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    // 73 platforms of 2,600 games: the real catalogue's ~190,000 games.
    for (let p = 0; p < 73; p += 1) await write(store, `p${p}`, gamesOf(`p${p}`, 2600, 1, 1 + p * 10_000));
    const { bytes } = await store.kvBytes();
    assert.ok(bytes < INDEX_KV_BUDGET_BYTES / 4, `the index holds ${(bytes / 1048576).toFixed(2)} MiB of KV`);
  });
});

describe("a platform pinned to one signature source", () => {
  it("is re-imported when the pin is new, and left alone once its import carries it", () => {
    const base = { slug: "atari-st", heavy: false, ingest: { state: "ingested" as const, at: 0 }, publish: null, cloneList: "", checkedAt: null };
    const wanted = { now: 0, format: 8, freshnessMs: 1, indexRefreshMs: 1, dumps: true, listed: "" } as unknown as Wanted;
    const before = { ...base, meta: { builtAt: "", format: 8, sourceUrl: "u" } };
    assert.equal(reimportWork(before, wanted, "u", "NoIntros"), "reimport", "imported before the pin");
    const after = { ...base, meta: { builtAt: "", format: 8, sourceUrl: "u", signature: "NoIntros" } };
    assert.equal(reimportWork(after, wanted, "u", "NoIntros"), null);
    assert.equal(reimportWork(before, wanted, "u"), null, "an unpinned platform is unaffected");
  });
});
