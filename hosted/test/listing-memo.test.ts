// What a listing keeps in memory between games and requests, and that a change is seen at once.
//
// Measured in Ether's own runtime over the test library (2026-12-25): a warm page of 100 games took
// 0.5 to 2.4 s of guest time, about half of it parsing the same few records again for each game. Each
// value kept is keyed by what makes it stale (a stored text, a blob's ref, an import's revision), so
// every test here reads twice to show the value is kept, changes what it came from, and reads again.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { IndexCatalogue, forgetPublishedRecords, rememberedRecords } from "../src/index-catalogue.ts";
import { gameExternalId } from "../src/intake/items.ts";
import { listedArchives } from "../src/intake/listed-copy.ts";
import { publishKey } from "../src/intake/publish.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { CollectionIndexer, clearParsedBuckets, lookupBucket } from "../src/providers/collections.ts";
import { RememberedParse, RememberedUpTo } from "../src/remembered.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Decode, utf8Encode } from "../src/sources/bytes.ts";
import { entriesIn, metadataFileText, type GameMetadata } from "../src/sources/catalogue-metadata.ts";
import { platformId } from "../src/sources/ids.ts";
import { noteRestriction } from "../src/sources/restricted.ts";
import { RRomsIndexer, clearParsedRRoms, repairRRoms } from "../src/sources/rroms.ts";
import { IndexStore, forgetSearchText, type StoredGame } from "../src/sources/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { indexSets, trustSets } from "../src/testing/platform-state.ts";
import { Visibility } from "../src/visibility.ts";
import { bodyOf } from "./body.ts";

const RROMS_POINTER = "rroms:v2:index";
const TAKEN = "idx:v1:taken";

function game(id: number, title: string): StoredGame {
  return { id, title, parts: [{ rom: `${title}.iso`, size: 1024, sha1: id.toString(16).padStart(40, "0"), crc32: "", region: "USA", revision: "" }] };
}

async function importGames(host: MemoryHost, slug: string, games: StoredGame[], accountOnly?: number[]): Promise<void> {
  await new IndexStore(host.kv, host).writePlatform(
    {
      slug,
      label: slug.toUpperCase(),
      games: games.length,
      records: games.length,
      source: { url: `https://example.test/${slug}.xml`, authority: "test", license: "test", header: slug },
      rejected: 0,
      ...(accountOnly === undefined ? {} : { accountOnly }),
    },
    new Uint8Array(0),
    new Uint8Array(0),
    games,
    games.map((g) => g.id),
  );
}

async function publishIds(host: MemoryHost, slug: string, ids: readonly number[]): Promise<void> {
  await host.kv.put(publishKey(slug), JSON.stringify({ ids: ids.map((id) => gameExternalId(slug, id)), at: "2026-12-01T00:00:00Z" }));
}

/** Every KV key and blob read from here on. */
function watch(host: MemoryHost): { keys: string[]; blobs: string[]; clear(): void } {
  const seen = { keys: [] as string[], blobs: [] as string[], clear: () => void ((seen.keys.length = 0), (seen.blobs.length = 0)) };
  const get = host.kv.get.bind(host.kv);
  host.kv.get = (key) => (seen.keys.push(key), get(key));
  for (const how of ["open", "read"] as const) {
    const read = (host.cache[how] as (...args: unknown[]) => unknown).bind(host.cache);
    (host.cache as unknown as Record<string, unknown>)[how] = (...args: unknown[]) => (seen.blobs.push(String(args[0])), read(...args));
  }
  return seen;
}

beforeEach(() => {
  clearParsedRRoms();
  clearParsedBuckets();
  forgetSearchText();
  forgetPublishedRecords();
});

describe("a value kept by the text it was parsed from", () => {
  it("is worked out once a text, and again when the text changes, by name", () => {
    const parsed: string[] = [];
    const held = new RememberedParse((raw: string) => (parsed.push(raw), { raw }));
    const first = held.of("gb", "1");
    assert.equal(held.of("gb", "1"), first);
    assert.deepEqual(held.of("nes", "1"), { raw: "1" });
    assert.deepEqual(held.of("gb", "2"), { raw: "2" });
    assert.deepEqual(held.of("gb", "1"), { raw: "1" }, "a value put back is worked out again, not taken from an older one");
    assert.deepEqual(parsed, ["1", "1", "2", "1"]);
  });
});

describe("values kept up to a size", () => {
  it("lets go of the one used longest ago, and keeps the newest whatever its size", () => {
    const held = new RememberedUpTo<string>(10);
    held.set("a", "A", 4);
    held.set("b", "B", 4);
    assert.equal(held.get("a"), "A");
    held.set("c", "C", 4);
    assert.deepEqual([held.get("a"), held.get("b"), held.get("c")], ["A", undefined, "C"]);
    held.set("a", "A2", 1);
    held.set("d", "D", 5);
    assert.deepEqual([held.get("a"), held.get("c"), held.get("d")], ["A2", "C", "D"], "a value set again counts once");
    held.set("e", "E", 50);
    assert.deepEqual([held.get("a"), held.get("d"), held.get("e")], [undefined, undefined, "E"]);
  });
});

describe("a game's metadata cut out of its shard", () => {
  // Titles and texts that look like the shard's own punctuation, in more bytes than characters.
  const texts = ["", 'ends with a comma,', '},"12":{"art":"no"}', "{{{", 'ポケモン "7":{ ', "a\\", "x".repeat(5000)];
  const games = new Map<number, GameMetadata>();
  for (let n = 0; n < 200; n += 1) games.set(7 + n * n * 1_009, { art: `${texts[n % texts.length]}${n}`, ...(n % 3 === 0 ? { ids: { IGDB: String(n), Other: "9" } } : {}), ...(n % 5 === 0 ? { igdb: { themes: texts } } : {}) });
  games.set(400_000_001, {});
  const shard = utf8Encode(metadataFileText({}, games).split("\n")[1]!);

  it("is what parsing the whole shard answers, for every game and for one it does not hold", () => {
    const whole = JSON.parse(utf8Decode(shard)) as Record<string, GameMetadata>;
    assert.equal(Object.keys(whole).length, games.size);
    for (const id of games.keys()) {
      assert.deepEqual(entriesIn(shard, [id]).get(id), whole[String(id)], String(id));
      assert.equal(entriesIn(shard, [id + 1]).size, 0, `${id + 1}`);
    }
    assert.equal(entriesIn(shard, [1, 12, 4_000_000_000]).size, 0, "before the first, inside a text, after the last");
    assert.equal(entriesIn(utf8Encode("{}"), [1]).size, 0);
    const many = [...games.keys(), 5];
    assert.deepEqual(entriesIn(shard, many), games, "many together, parsed whole");
  });

  it("is refused by the build when an entry would read as another game", () => {
    assert.throws(() => metadataFileText({}, new Map([[1, { byYear: { "1999": {} } } as unknown as GameMetadata]])), /under a number/);
  });
});

describe("the r-Roms index in a listing", () => {
  const GAMES = [1, 2, 3].map((id) => ({
    id,
    platformSlug: "ngc",
    title: `Game ${id} (USA)`,
    parts: [{ romName: `Game ${id} (USA).iso`, sha1: id.toString(16).padStart(40, "0") }],
  }));
  const setOf = (identifier: string, size: number) => ({ identifier, files: GAMES.map((g) => ({ name: `Game ${g.id} (USA).zip`, size: size + g.id })) });

  async function library(): Promise<MemoryHost> {
    const host = new MemoryHost();
    await indexSets(host, "ngc", [setOf("set-a", 100), setOf("set-b", 200)]);
    await trustSets(host, [{ slug: "ngc", id: "set-a" }]);
    return host;
  }
  const sizes = async (host: MemoryHost): Promise<Array<number | undefined>> => {
    const listed = await listedArchives(host, GAMES);
    return GAMES.map((g) => listed.get(g.id)?.size);
  };

  it("is read once for every page an instance answers", async () => {
    const host = await library();
    const ref = (await host.kv.get(RROMS_POINTER))!;
    const seen = watch(host);
    assert.deepEqual(await sizes(host), [101, 102, 103]);
    assert.deepEqual(await sizes(host), [101, 102, 103]);
    assert.equal(seen.blobs.filter((blob) => blob === ref).length, 1);
  });

  it("is read again when it is rebuilt", async () => {
    const host = await library();
    assert.deepEqual(await sizes(host), [101, 102, 103]);
    await trustSets(host, [{ slug: "ngc", id: "set-b" }]);
    assert.deepEqual(await sizes(host), [201, 202, 203], "the set trusted now");
    await trustSets(host, []);
    assert.deepEqual(await sizes(host), [undefined, undefined, undefined], "no set trusted: the catalogue's own files");
  });

  it("is known evicted by the jobs that rebuild it, though this instance still holds it", async () => {
    const host = await library();
    assert.deepEqual(await sizes(host), [101, 102, 103]);
    host.cache.delete!((await host.kv.get(RROMS_POINTER))!);
    assert.deepEqual(await sizes(host), [101, 102, 103], "the bytes the ref names have not changed");
    assert.equal(await new RRomsIndexer(host).stale(), true);
    host.http.fetch = async () => ({ status: 200, headers: {}, body: "" });
    assert.deepEqual(await sizes(host), [undefined, undefined, undefined], "found gone, so not answered from memory");
    assert.match((await repairRRoms(host, true)) ?? "", /could not be read/);
    assert.equal(await new RRomsIndexer(host).stale(), false);
  });

  it("is a rebuilt set index's answer on the next page, and an item learnt to need an account is passed by", async () => {
    const host = await library();
    assert.deepEqual(await sizes(host), [101, 102, 103]);
    await indexSets(host, "ngc", [setOf("set-a", 300)]);
    assert.deepEqual(await sizes(host), [301, 302, 303]);
    await noteRestriction(host.kv, "set-a", true);
    assert.deepEqual(await sizes(host), [undefined, undefined, undefined]);
    await noteRestriction(host.kv, "set-a", false);
    assert.deepEqual(await sizes(host), [301, 302, 303]);
  });
});

describe("a platform's set index in a listing", () => {
  it("is read once for every page, on the platform with the largest", async () => {
    clearParsedBuckets();
    const host = new MemoryHost();
    const blobs = new BlobStore(host, "library");
    // PlayStation's size: 16 name buckets and 16 of disc images, 21 MB together.
    const keys: string[] = [];
    const bucketsOf = async (kind: string, bytes: number): Promise<string[]> => {
      const refs: string[] = [];
      for (let bucket = 0; bucket < 16; bucket += 1) {
        let n = 0;
        while (lookupBucket(`${kind} ${n}`) !== bucket) n += 1;
        keys.push(`${kind} ${n}`);
        refs.push(await blobs.putText(`${kind}${bucket}`, JSON.stringify([{ identifier: "set", name: "x".repeat(bytes), size: 1, key: `${kind} ${n}`, published: "" }])));
      }
      return refs;
    };
    const refs = await bucketsOf("name", 1_000_000);
    const images = await bucketsOf("image", 300_000);
    await host.kv.put("collections:lookup:v1:psx", JSON.stringify({ v: 2, query: 0, refs, builtAt: "2026-12-26", partial: false, archives: 16, digests: [], images, packed: [], packedNames: [] }));
    let opens = 0;
    const open = host.cache.open.bind(host.cache);
    host.cache.open = (ref) => {
      opens += 1;
      return open(ref);
    };
    const page = async (): Promise<number> => {
      const indexer = new CollectionIndexer(host.kv, { blobs });
      let found = 0;
      for (const key of keys) found += (await indexer.candidates("psx", key, blobs)).length + (await indexer.discImages("psx", key, blobs)).length;
      return found;
    };
    assert.equal(await page(), 32);
    assert.equal(opens, 32, "each bucket once");
    assert.equal(await page(), 32);
    assert.equal(opens, 32, "and none again for the next page");
    clearParsedBuckets();
  });
});

describe("a page of one platform", () => {
  const catalogueOf = (host: MemoryHost, leftOut: string[] = []) =>
    new IndexCatalogue(new IndexStore(host.kv, host), rememberedRecords(host.kv, publishKey), null, async () => new Set(leftOut));

  async function library(): Promise<MemoryHost> {
    const host = new MemoryHost();
    await importGames(host, "gb", [game(1, "Alpha"), game(2, "Beta")]);
    await importGames(host, "nes", [game(11, "Gamma")]);
    await importGames(host, "snes", [game(21, "Delta")]);
    for (const [slug, ids] of [["gb", [1, 2]], ["nes", [11]], ["snes", [21]]] as const) await publishIds(host, slug, ids);
    return host;
  }

  it("reads that platform's metadata alone", async () => {
    const host = await library();
    configure({ host });
    const seen = watch(host);
    const response = await dispatch({ method: "GET", path: `/api/roms?platform_ids=${platformId("gb")}&limit=10` });
    assert.equal((bodyOf(response) as { total: number }).total, 2);
    assert.deepEqual([...new Set(seen.keys.filter((key) => /^idx:v1:.+:meta$/.test(key)))], ["idx:v1:gb:meta"]);
    const unknown = await dispatch({ method: "GET", path: "/api/roms?platform_ids=5&limit=10" });
    assert.equal(unknown.status, 404);
  });

  it("names, resolves and pages a platform as the whole listing does", async () => {
    const host = await library();
    assert.equal(await catalogueOf(host).slugOf(platformId("nes")), "nes");
    assert.equal(await catalogueOf(host).platformName("nes"), "NES");
    // Left out by the owner: not listed, though its index stays.
    const without = catalogueOf(host, ["nes"]);
    assert.equal(await without.slugOf(platformId("nes")), null);
    assert.equal(await without.platformName("nes"), null);
    assert.equal((await without.page({ platformSlug: "nes", offset: 0, limit: 10 })).total, 0);
    // Metadata with no place in the index yet, as an import writes it first: not listed either.
    await host.kv.put("idx:v1:gba:meta", (await host.kv.get("idx:v1:gb:meta"))!);
    assert.equal(await catalogueOf(host).slugOf(platformId("gba")), null);
    assert.equal((await catalogueOf(host).page({ platformSlug: "gba", offset: 0, limit: 10 })).total, 0);
    // An index entry whose metadata is gone.
    await host.kv.delete("idx:v1:snes:meta");
    assert.equal(await catalogueOf(host).slugOf(platformId("snes")), null);
    assert.deepEqual((await catalogueOf(host).platforms()).map((platform) => platform.slug), ["gb", "nes"]);
  });
});

describe("the platform that holds a game", () => {
  const locate = (host: MemoryHost, id: number) => new IndexStore(host.kv, host).locate(id);

  it("is found without reading the id record again, until an import changes it", async () => {
    const host = new MemoryHost();
    await importGames(host, "gb", [game(1, "Alpha"), game(2, "Beta")]);
    await importGames(host, "nes", [game(11, "Gamma")]);
    assert.deepEqual(await locate(host, 11), { slug: "nes", gameId: 0 });
    const seen = watch(host);
    assert.deepEqual(await locate(host, 2), { slug: "gb", gameId: 1 });
    assert.equal(seen.keys.includes(TAKEN), false);
    // An import that drops a game, moves one and adds one.
    await new Promise((done) => setTimeout(done, 2));
    await importGames(host, "gb", [game(2, "Beta"), game(3, "Epsilon"), game(4, "Zeta")]);
    assert.equal(await locate(host, 1), null);
    assert.deepEqual(await locate(host, 2), { slug: "gb", gameId: 0 });
    assert.deepEqual(await locate(host, 4), { slug: "gb", gameId: 2 });
    assert.deepEqual(await locate(host, 11), { slug: "nes", gameId: 0 });
  });

  it("is found by the id record when the index lost the platform, and not once that is gone too", async () => {
    const host = new MemoryHost();
    await importGames(host, "gb", [game(1, "Alpha")]);
    await importGames(host, "nes", [game(11, "Gamma")]);
    assert.deepEqual(await locate(host, 11), { slug: "nes", gameId: 0 });
    const index = JSON.parse((await host.kv.get("idx:v1:meta"))!) as { platforms: Record<string, unknown> };
    delete index.platforms.nes;
    await host.kv.put("idx:v1:meta", JSON.stringify(index));
    assert.deepEqual(await locate(host, 11), { slug: "nes", gameId: 0 });
    const taken = JSON.parse((await host.kv.get(TAKEN))!) as { platforms: Record<string, unknown> };
    delete taken.platforms.nes;
    await host.kv.put(TAKEN, JSON.stringify(taken));
    assert.equal(await locate(host, 11), null);
  });

  it("is not kept from an older revision that stood in for one that could not be read", async () => {
    const host = new MemoryHost();
    await importGames(host, "gb", [game(1, "Alpha")]);
    const older = (await host.kv.get(TAKEN))!;
    await new Promise((done) => setTimeout(done, 2));
    await importGames(host, "gb", [game(2, "Beta"), game(3, "Epsilon")]);
    const newer = (await host.kv.get(TAKEN))!;
    // Two imports' writes crossed, and the platform's own blob cannot be read: the older ids stand in.
    await host.kv.put(TAKEN, older);
    const read = host.cache.read!;
    host.cache.read = () => {
      throw new Error("host_error: blobcache: blob not found");
    };
    assert.deepEqual(await locate(host, 1), { slug: "gb", gameId: 0 });
    host.cache.read = read;
    await host.kv.put(TAKEN, newer);
    assert.equal(await locate(host, 1), null);
    assert.deepEqual(await locate(host, 3), { slug: "gb", gameId: 1 });
  });
});

describe("a published list with games taken out", () => {
  const GAMES = [game(1, "Alpha"), game(2, "Beta"), game(3, "Gamma"), game(4, "Delta")];
  const titles = async (catalogue: IndexCatalogue): Promise<string[]> =>
    (await catalogue.page({ platformSlug: "gb", offset: 0, limit: 10 })).items.map((item) => item.title);

  it("is filtered once while no account is saved, and follows the account, the import and the publish", async () => {
    const host = new MemoryHost();
    let account = false;
    const catalogue = () => new IndexCatalogue(new IndexStore(host.kv, host), rememberedRecords(host.kv, publishKey), null, undefined, async () => account);
    await importGames(host, "gb", GAMES, [2]);
    await publishIds(host, "gb", [1, 2, 3, 4]);
    assert.deepEqual(await titles(catalogue()), ["Alpha", "Gamma", "Delta"]);
    // The second page works out no positions: they are the one read of the platform's id list.
    const store = new IndexStore(host.kv, host);
    let idLists = 0;
    const ids = store.ids.bind(store);
    store.ids = (slug) => ((idLists += 1), ids(slug));
    const again = new IndexCatalogue(store, rememberedRecords(host.kv, publishKey), null, undefined, async () => account);
    assert.deepEqual(await titles(again), ["Alpha", "Gamma", "Delta"]);
    assert.equal(idLists, 0);
    account = true;
    assert.deepEqual(await titles(catalogue()), ["Alpha", "Beta", "Gamma", "Delta"], "an account saved");
    account = false;
    assert.deepEqual(await titles(catalogue()), ["Alpha", "Gamma", "Delta"], "and removed");
    // The same games, another of them only an account could download: the same number, in a new import.
    await new Promise((done) => setTimeout(done, 2));
    await importGames(host, "gb", GAMES, [3]);
    assert.deepEqual(await titles(catalogue()), ["Alpha", "Beta", "Delta"], "another import");
    await publishIds(host, "gb", [1, 3, 4]);
    assert.deepEqual(await titles(catalogue()), ["Alpha", "Delta"], "another publish");
  });

  it("is each viewer's own where a Rule hides games from one", async () => {
    const host = new MemoryHost();
    await importGames(host, "gb", GAMES);
    await publishIds(host, "gb", [1, 2, 3, 4]);
    const hiddenFrom: Record<string, number> = { "91": 1, "92": 4 };
    const read = rememberedRecords(host.kv, publishKey);
    const page = async (viewer: string): Promise<string[]> => {
      const hidden = gameExternalId("gb", hiddenFrom[viewer] ?? 0);
      const visibility = new Visibility(viewer, async (ids) => ids.filter((id) => id !== hidden), Date.now() + 10_000);
      return await titles(new IndexCatalogue(new IndexStore(host.kv, host), read, visibility));
    };
    for (let round = 0; round < 2; round += 1) {
      assert.deepEqual(await page("91"), ["Beta", "Gamma", "Delta"]);
      assert.deepEqual(await page("92"), ["Alpha", "Beta", "Gamma"]);
      assert.deepEqual(await page("93"), ["Alpha", "Beta", "Gamma", "Delta"]);
    }
  });
});

describe("the game id list", () => {
  it("is in number order whatever the ids' lengths", async () => {
    const host = new MemoryHost();
    const ids = [2_000_000_000, 9, 10, 100, 1_000_000, 99];
    await importGames(host, "gb", ids.map((id) => game(id, `Game ${id}`)));
    await publishIds(host, "gb", ids);
    configure({ host });
    const response = await dispatch({ method: "GET", path: "/api/roms/identifiers" });
    assert.deepEqual(bodyOf(response), [9, 10, 99, 100, 1_000_000, 2_000_000_000]);
  });
});
