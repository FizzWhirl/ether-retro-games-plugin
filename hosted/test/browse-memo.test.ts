// What a browse keeps between requests, and that keeping it never changes an answer.
//
// Measured in Ether's own QuickJS runtime against a live library (73 platforms, 186,000 published
// items): a global search took 5.4 s, a platform page 2.0 s and the platform list 0.85 s, all of it
// guest time spent re-reading and re-parsing values that had not changed since the last request —
// published records, every platform's search lines — and decoding a 256-game shard
// for each search result. Each memo below is keyed by the exact value it was built from (a KV
// string compared whole, or a content-addressed blob span), so a changed value is always re-read.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { IndexCatalogue, forgetPublishedRecords, rememberedRecords } from "../src/index-catalogue.ts";
import { publishKey, publishRevKey } from "../src/intake/publish.ts";
import { packRecords } from "../src/packed.ts";
import { packGames, unpackGameAt, unpackGames, unpackGamesAt } from "../src/sources/games-codec.ts";
import { IndexStore, forgetSearchText, scanLines, type StoredGame } from "../src/sources/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

function gamesOf(slug: string, count: number, firstId: number): StoredGame[] {
  return Array.from({ length: count }, (_, g) => {
    const title = g % 7 === 3 ? `${slug} Pokémon ${g} (Japan)` : `${slug} Game ${g} (USA)`;
    return {
      id: firstId + g,
      title,
      ...(g % 5 === 0 ? { cloneOf: `${slug} parent ${g}` } : {}),
      parts: Array.from({ length: 1 + (g % 3) }, (_, p) => ({
        rom: p === 0 && g % 2 === 0 ? title.toLowerCase() : `${title} (Disc ${p + 1}).bin`,
        size: g % 4 === 0 ? null : 1000 + g * 3 + p,
        sha1: ((g * 7 + p) >>> 0).toString(16).padStart(40, "a"),
        crc32: g % 6 === 0 ? "" : ((g * 13 + p) >>> 0).toString(16).padStart(8, "1"),
        region: g % 7 === 3 ? "Japan" : "USA",
        revision: g % 9 === 0 ? "Rev 1" : "",
        ...(p === 1 ? { status: "baddump" } : {}),
      })),
    };
  });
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

describe("a set's short name", () => {
  it("finds the set by the name a client shows, and stays out of the titles", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    const games: StoredGame[] = [
      { id: 7001, title: "Puzzle Bobble / Bust-A-Move (Neo-Geo, NGM-083)", setName: "pbobblen", parts: [{ rom: "d96-07.ep1", size: 524288, sha1: "a".repeat(40), crc32: "12345678", region: "", revision: "" }] },
      { id: 7002, title: "Metal Slug - Super Vehicle-001", setName: "mslug", parts: [{ rom: "201-p1.p2", size: 2097152, sha1: "b".repeat(40), crc32: "87654321", region: "", revision: "" }] },
    ];
    await write(store, "arcade", games);
    assert.deepEqual(await store.matches("arcade", "pbobblen"), [7001]);
    assert.deepEqual(await store.matches("arcade", "metal slug"), [7002]);
    assert.deepEqual(await store.searchTitles("arcade"), [
      { id: 7001, title: "puzzle bobble / bust-a-move (neo-geo, ngm-083)" },
      { id: 7002, title: "metal slug - super vehicle-001" },
    ]);
  });
});

describe("one game out of a packed shard", () => {
  it("is the game the whole decode answers at that position", () => {
    const games = gamesOf("md", 256, 5000);
    const raw = packGames(games);
    const all = unpackGames(raw);
    for (const position of [0, 1, 3, 100, 254, 255]) assert.deepEqual(unpackGameAt(raw, position), all[position]);
    assert.equal(unpackGameAt(raw, 256), null);
    assert.equal(unpackGameAt(raw, -1), null);
    const some = unpackGamesAt(raw, [200, 7, 7, 31, 999]);
    assert.deepEqual([...some.keys()].sort((a, b) => a - b), [7, 31, 200]);
    for (const [position, game] of some) assert.deepEqual(game, all[position]);
  });
});

describe("the line scan", () => {
  /** The scan it replaced: split into lines and test each title. */
  function byLines(raw: string, wanted: string): number[] {
    const out: number[] = [];
    for (const line of raw.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab <= 0) continue;
      if (!line.slice(tab + 1).includes(wanted)) continue;
      const id = Number.parseInt(line.slice(0, tab), 10);
      if (Number.isSafeInteger(id) && id > 0) out.push(id);
    }
    return out;
  }

  it("finds exactly the lines a line-by-line test finds", () => {
    const raw = [
      "12\tzelda",
      "13\tthe legend of zelda zelda",
      "\tzelda without an id",
      "zelda without a tab",
      "1212\t2 in the title",
      "14\tno match",
      "0\tzelda with id zero",
      "15\tpokémon zelda",
      "x9\tzelda with a bad id",
      "",
      "16\tends with zelda",
    ].join("\n");
    for (const wanted of ["zelda", "12", "2", "1\t", "a", "é", "with", "ends with zelda", "nothing"]) {
      assert.deepEqual(scanLines(raw, wanted), byLines(raw, wanted), wanted);
    }
  });
});

describe("a page of search results", () => {
  it("loads the same games as one lookup per id, reading each shard once", async () => {
    forgetSearchText();
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    const games = gamesOf("md", 700, 40_000);
    await write(store, "md", games);
    const ids = [games[600]!.id, games[3]!.id, 1, games[4]!.id, games[699]!.id];
    const expected = [];
    for (const id of ids) expected.push(await store.gameById("md", id));
    let reads = 0;
    const read = host.cache.read!.bind(host.cache);
    host.cache.read = (ref, range) => {
      reads += 1;
      return read(ref, range);
    };
    assert.deepEqual(await store.gamesByIds("md", ids), expected);
    assert.equal(expected[2], null, "an id the platform does not hold");
    // The id section, then shard 0 (games 3 and 4) and shard 2 (600 and 699): once each.
    assert.equal(reads, 3);
  });

  it("finds a needle again without reading the search lines", async () => {
    forgetSearchText();
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    const games = gamesOf("md", 300, 60_000);
    await write(store, "md", games);
    const first = await store.matches("md", "Pokémon 1");
    let reads = 0;
    const read = host.cache.read!.bind(host.cache);
    host.cache.read = (ref, range) => {
      reads += 1;
      return read(ref, range);
    };
    assert.deepEqual(await store.matches("md", "pokémon 1"), first);
    assert.deepEqual(first, games.filter((game) => game.title.toLowerCase().includes("pokémon 1")).map((game) => game.id));
    assert.deepEqual(await store.matches("md", "29 game", ["29", "game"]), games.filter(({ title }) => /game/i.test(title) && title.includes("29")).map(({ id }) => id), "the words, in any order");
    assert.deepEqual(await store.matches("md", "29 game"), [], "remembered apart from the text itself");
    assert.deepEqual(await store.matches("md", "game 29"), games.filter((game) => game.title.toLowerCase().includes("game 29")).map((game) => game.id));
    assert.equal(reads, 0, "the lines are held by the blob span they came from");
  });
});

describe("a published record", () => {
  it("is parsed once while its stored value is unchanged, and re-read when it changes", async () => {
    forgetPublishedRecords();
    const host = new MemoryHost();
    const read = rememberedRecords(host.kv, publishKey);
    assert.equal(await read("gb"), null);
    await host.kv.put(publishKey("gb"), JSON.stringify({ ids: ["game.gb.1", "game.gb.2", 3] }));
    const first = await read("gb");
    assert.deepEqual(first?.ids, ["game.gb.1", "game.gb.2"]);
    assert.equal(await read("gb"), first, "the same value answers the same list");
    await host.kv.put(publishKey("gb"), JSON.stringify({ ids: ["game.gb.1"] }));
    assert.deepEqual((await read("gb"))?.ids, ["game.gb.1"]);
    await host.kv.put(publishKey("gb"), "not json");
    assert.equal(await read("gb"), null);
    await host.kv.delete(publishKey("gb"));
    assert.equal(await read("gb"), null);
  });

  it("is not read again while its revision is unchanged, and is read when the revision changes or goes", async () => {
    forgetPublishedRecords();
    const host = new MemoryHost();
    const gets: string[] = [];
    const kv = { get: (k: string) => (gets.push(k), host.kv.get(k)) };
    const read = rememberedRecords(kv, publishKey, publishRevKey);
    await host.kv.put(publishKey("gb"), JSON.stringify({ ids: ["game.gb.1", "game.gb.2"] }));
    await host.kv.put(publishRevKey("gb"), "r1");
    const first = await read("gb");
    assert.deepEqual(first?.ids, ["game.gb.1", "game.gb.2"]);
    gets.length = 0;
    assert.equal(await read("gb"), first);
    assert.deepEqual(gets, [publishRevKey("gb")], "an unchanged revision reads only the revision");
    // A publish writes a new record and a new revision: the new record is answered.
    await host.kv.put(publishKey("gb"), JSON.stringify({ ids: ["game.gb.1"] }));
    await host.kv.put(publishRevKey("gb"), "r2");
    assert.deepEqual((await read("gb"))?.ids, ["game.gb.1"]);
    // No revision (a write in progress, or a record from before revisions): the record is read.
    await host.kv.delete(publishRevKey("gb"));
    await host.kv.put(publishKey("gb"), JSON.stringify({ ids: ["game.gb.3"] }));
    gets.length = 0;
    assert.deepEqual((await read("gb"))?.ids, ["game.gb.3"]);
    assert.ok(gets.includes(publishKey("gb")));
    // A revision read before a write, beside the record written after it, is not trusted later.
    await host.kv.put(publishRevKey("gb"), "r3");
    assert.deepEqual((await read("gb"))?.ids, ["game.gb.3"]);
    await host.kv.put(publishKey("gb"), JSON.stringify({ ids: ["game.gb.4"] }));
    await host.kv.put(publishRevKey("gb"), "r4");
    assert.deepEqual((await read("gb"))?.ids, ["game.gb.4"]);
  });

  it("reaches the platform list as soon as a publish changes it", async () => {
    forgetPublishedRecords();
    forgetSearchText();
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    const games = gamesOf("gb", 10, 70_000);
    await write(store, "gb", games);
    const catalogue = () => new IndexCatalogue(new IndexStore(host.kv, host), rememberedRecords(host.kv, publishKey));
    await host.kv.put(publishKey("gb"), JSON.stringify({ ids: games.slice(0, 4).map((game) => `game.gb.${game.id}`) }));
    assert.equal((await catalogue().platforms())[0]?.records, 4);
    assert.equal((await catalogue().platforms())[0]?.records, 4);
    await host.kv.put(publishKey("gb"), JSON.stringify({ ids: games.slice(0, 7).map((game) => `game.gb.${game.id}`) }));
    assert.equal((await catalogue().platforms())[0]?.records, 7);
    const page = await catalogue().page({ platformSlug: "gb", search: "gb ", offset: 0, limit: 50 });
    assert.equal(page.total, 7);
  });
});
