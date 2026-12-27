// The listing must agree with the library.
//
// 1G1R is applied at publish time (`docs/titles.md` calls it "a selection policy applied at
// listing time"), and publish writes only the selected items to Ether's store. The index
// keeps every record, on purpose: a hidden variant must stay resolvable when a client asks
// for it by id.
//
// `IndexCatalogue.page` therefore has to subtract what publish did not surface. It did not,
// and the live symptom was a setting that looked broken: with 1G1R on, `64dd` held 18 items
// in the console while `/api/roms` still returned 25, and `/api/roms/identifiers` listed
// neither — so a client was told to delete variants it was still being shown.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { IndexCatalogue, type PublishedReader } from "../src/index-catalogue.ts";
import { gameExternalId } from "../src/intake/items.ts";
import type { IndexStore, PlatformMeta, StoredGame } from "../src/sources/store.ts";

function stored(id: number, title: string): StoredGame {
  return {
    id,
    title,
    parts: [
      {
        rom: `${title}.bin`,
        size: 1024,
        sha1: `${id}`.padStart(40, "a"),
        crc32: `${id}`.padStart(8, "1"),
        region: "USA",
        revision: "",
      },
    ],
  };
}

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
  builtAt: "2026-11-17T00:00:00Z",
  rejected: 0,
};

function fakeStore(platforms: Record<string, StoredGame[]>): IndexStore {
  const metas = Object.entries(platforms).map(([slug, games]) => ({
    ...META,
    slug,
    label: slug.toUpperCase(),
    games: games.length,
    records: games.length,
  }));
  return {
    // A page of one platform asks the index whether it holds it, then for its metadata alone.
    meta: async () => ({ version: 1, builtAt: "", platforms: Object.fromEntries(metas.map((meta) => [meta.slug, {}])) }),
    platforms: async () => metas,
    platform: async (slug: string) => metas.find((meta) => meta.slug === slug) ?? null,
    games: async (slug: string, offset: number, limit: number) =>
      (platforms[slug] ?? []).slice(offset, offset + limit),
    // A page reads the window of published games by their positions in the index.
    gamesAtPositions: async (slug: string, positions: readonly number[]) =>
      positions.map((position) => (platforms[slug] ?? [])[position] ?? null),
    // The id buckets: every id the platform owns, which is what `externalIds` reads.
    ids: async (slug: string) => (platforms[slug] ?? []).map((game) => game.id),
    // The search index. `null` here means "not indexed yet", which makes the catalogue fall
    // back to the shard walk — exactly what a platform ingested before the index existed does.
    matches: async (slug: string, needle: string, words?: readonly string[]) =>
      (platforms[slug] ?? [])
        .filter((game) => (words ?? [needle.toLowerCase()]).every((word) => game.title.toLowerCase().includes(word)))
        .map((game) => game.id),
    writeSearch: async () => {},
    locate: async () => null,
    // A search index match loads the game by id, so the double has to be able to answer one.
    game: async (slug: string, index: number) => (platforms[slug] ?? [])[index] ?? null,
    gameById: async (slug: string, id: number) =>
      (platforms[slug] ?? []).find((game) => game.id === id) ?? null,
    // A page of search results loads its games together.
    gamesByIds: async (slug: string, ids: readonly number[]) =>
      ids.map((id) => (platforms[slug] ?? []).find((game) => game.id === id) ?? null),
    bySha1: async () => null,
    byCrc32: async () => null,
  } as unknown as IndexStore;
}

/** A published record naming only the ids given, or `null` for "never published". */
function publishes(slugs: Record<string, number[] | null>): PublishedReader {
  return async (slug) => {
    const ids = slugs[slug];
    if (ids === undefined || ids === null) return null;
    return { ids: ids.map((id) => gameExternalId(slug, id)), at: "" };
  };
}

// Four Game Boy games; a 1G1R pass kept 1 and 3.
const GB = [stored(1, "Alpha (USA)"), stored(2, "Alpha (Japan)"), stored(3, "Beta (USA)"), stored(4, "Beta (Japan)")];

describe("the catalogue lists what the library holds", () => {
  it("hides a variant publish did not surface", async () => {
    const catalogue = new IndexCatalogue(fakeStore({ gb: GB }), publishes({ gb: [1, 3] }));
    const page = await catalogue.page({ platformSlug: "gb", offset: 0, limit: 50 });
    assert.deepEqual(
      page.items.map((game) => game.title),
      ["Alpha (USA)", "Beta (USA)"],
    );
    assert.equal(page.total, 2, "the total must count the library, not the DAT");
  });

  it("lists everything when the platform has never published", async () => {
    // `null` is "unknown", not "empty". An unreadable or missing record — a publish killed by
    // a deadline, which is what happened to `snes` live — must not blank a whole platform.
    const catalogue = new IndexCatalogue(fakeStore({ gb: GB }), publishes({ gb: null }));
    const page = await catalogue.page({ platformSlug: "gb", offset: 0, limit: 50 });
    assert.equal(page.total, 4);
    assert.equal(page.items.length, 4);
  });

  it("does not blank a platform whose record cannot be read", async () => {
    const read: PublishedReader = async () => {
      throw new Error("kv unavailable");
    };
    const catalogue = new IndexCatalogue(fakeStore({ gb: GB }), read);
    const page = await catalogue.page({ platformSlug: "gb", offset: 0, limit: 50 });
    assert.equal(page.total, 4, "an unreadable record is unknown, not empty");
  });

  it("pages over the kept games, not the skipped ones", async () => {
    // Positions have to be positions in the *filtered* list. Slicing the index and then
    // filtering would skip a kept game every time a hidden one fell inside the window.
    const catalogue = new IndexCatalogue(fakeStore({ gb: GB }), publishes({ gb: [1, 3] }));
    const first = await catalogue.page({ platformSlug: "gb", offset: 0, limit: 1 });
    assert.deepEqual(first.items.map((g) => g.title), ["Alpha (USA)"]);
    assert.equal(first.total, 2);

    const second = await catalogue.page({ platformSlug: "gb", offset: 1, limit: 1 });
    assert.deepEqual(second.items.map((g) => g.title), ["Beta (USA)"], "offset 1 is the second kept game");

    const past = await catalogue.page({ platformSlug: "gb", offset: 2, limit: 5 });
    assert.equal(past.items.length, 0, "past the end is empty, not a repeat of the last page");
  });

  it("reads only a deep page's own games, never the ones before it", async () => {
    // Argosy syncs the whole library 100 at a time; walking from the first game made a page at
    // offset 60,000 take 15 s (live, 2026-11-25).
    const many = Array.from({ length: 5000 }, (_, at) => stored(at + 1, `Game ${String(at + 1).padStart(5, "0")} (USA)`));
    const store = fakeStore({ gb: many });
    let walked = 0;
    let decoded = 0;
    const games = store.games.bind(store);
    store.games = async (slug, offset, limit) => {
      walked += 1;
      return await games(slug, offset, limit);
    };
    const at = store.gamesAtPositions.bind(store);
    store.gamesAtPositions = async (slug, positions) => {
      decoded += positions.length;
      return await at(slug, positions);
    };
    const kept = many.filter((game) => game.id % 2 === 0).map((game) => game.id);
    const catalogue = new IndexCatalogue(store, publishes({ gb: kept }));
    const page = await catalogue.page({ platformSlug: "gb", offset: 2000, limit: 100 });
    assert.equal(page.items[0]!.title, "Game 04002 (USA)", "the 2,001st kept game");
    assert.equal(page.items.length, 100);
    assert.equal(walked, 0, "no walk from the first game");
    assert.equal(decoded, 100, "only the page's own games are read");
  });

  it("carries an offset across platforms", async () => {
    // A cross-platform browse is a concatenation; the offset walks one platform's kept games
    // and then the next's, which is where an off-by-one in the skip subtraction shows up.
    const catalogue = new IndexCatalogue(
      fakeStore({ gb: GB, nes: [stored(10, "Gamma (USA)"), stored(11, "Delta (USA)")] }),
      publishes({ gb: [1, 3], nes: [10] }),
    );
    const page = await catalogue.page({ offset: 0, limit: 10 });
    assert.deepEqual(
      page.items.map((game) => game.title),
      ["Alpha (USA)", "Beta (USA)", "Gamma (USA)"],
      "gb sorts before nes and each contributes only its kept games",
    );
    assert.equal(page.total, 3);

    const straddle = await catalogue.page({ offset: 1, limit: 2 });
    assert.deepEqual(straddle.items.map((game) => game.title), ["Beta (USA)", "Gamma (USA)"]);
  });

  it("counts a search over the kept games only", async () => {
    const catalogue = new IndexCatalogue(fakeStore({ gb: GB }), publishes({ gb: [1, 3] }));
    const page = await catalogue.page({ platformSlug: "gb", search: "alpha", offset: 0, limit: 50 });
    assert.deepEqual(page.items.map((game) => game.title), ["Alpha (USA)"]);
    assert.equal(page.total, 1, "the hidden Japanese Alpha must not count as a match");
  });

  it("looks for the words of a search nothing holds as typed, and pages through them", async () => {
    const games = [
      { ...GB[0]!, id: 1, title: "God of War - Chains of Olympus (USA)" },
      { ...GB[0]!, id: 2, title: "God of War - Ghost of Sparta (USA)" },
      { ...GB[0]!, id: 3, title: "Chains (USA)" },
    ];
    const catalogue = new IndexCatalogue(fakeStore({ psp: games }), publishes({ psp: [1, 2, 3] }));
    const found = async (search: string, offset = 0) => (await catalogue.page({ search, offset, limit: 1 })).items.map((game) => game.title);
    assert.deepEqual(await found("God of War: Chains of Olympus"), ["God of War - Chains of Olympus (USA)"]);
    assert.deepEqual(await found("war god", 1), ["God of War - Ghost of Sparta (USA)"]);
    assert.deepEqual(await found("chains"), ["God of War - Chains of Olympus (USA)"], "a search that is found as typed stays as it was");
    assert.deepEqual([await found("chains"), await found("sparta chains"), await found("the")], [["God of War - Chains of Olympus (USA)"], [], []]);
  });

  it("reports the published count per platform", async () => {
    const catalogue = new IndexCatalogue(fakeStore({ gb: GB }), publishes({ gb: [1, 3] }));
    const platforms = await catalogue.platforms();
    assert.deepEqual(platforms, [{ slug: "gb", name: "GB", records: 2 }]);
  });

  it("answers a search from the index without decoding the game shards", async () => {
    // **A global search used to decode every game.** `/api/roms?search_term=…` read all 57
    // platforms' game shards and `JSON.parse`-d 42,203 games, which overran the adapter's 30 s and
    // returned no body at all. A platform-limited search answered in 0.46 s, which is what proved
    // the cost was the full decode rather than the matching.
    //
    // The index is `<id>\t<title>` lines, so the only shard work left is loading the games that
    // actually matched — and only for the page returned.
    const shardReads: Array<[string, number, number]> = [];
    const store = fakeStore({ gb: GB });
    const spied = {
      ...store,
      platforms: async () => [{ ...META, slug: "gb", label: "GB", games: GB.length, records: GB.length }],
      games: async (slug: string, offset: number, limit: number) => {
        shardReads.push([slug, offset, limit]);
        return GB.slice(offset, offset + limit);
      },
    } as unknown as IndexStore;
    const catalogue = new IndexCatalogue(spied, publishes({ gb: null }));

    const page = await catalogue.page({ platformSlug: "gb", search: "beta", offset: 0, limit: 10 });
    assert.deepEqual(
      page.items.map((game) => game.title),
      ["Beta (USA)", "Beta (Japan)"],
      "the index decided the matches",
    );
    assert.equal(page.total, 2);
    // Two matched games, so two by-id loads — and **no shard walk**. Before the index this was
    // `games(slug, 0, 500)` over the whole platform.
    assert.deepEqual(
      shardReads,
      [],
      `the shard walk must not run when an index exists; saw ${JSON.stringify(shardReads)}`,
    );
  });

  it("falls back to the shard walk for a platform with no index yet", async () => {
    // A platform ingested before the index existed must still answer, because reporting a title
    // absent because an optimisation had not run is worse than being slow.
    const store = fakeStore({ gb: GB });
    const spied = {
      ...store,
      matches: async () => null,
    } as unknown as IndexStore;
    const catalogue = new IndexCatalogue(spied, publishes({ gb: null }));
    const page = await catalogue.page({ platformSlug: "gb", search: "beta", offset: 0, limit: 10 });
    assert.equal(page.total, 2);
  });

  it("reports the published ids, and every id when it never published", async () => {
    // Identifiers is a *delete* list: a platform left out of it is a platform the client
    // removes. So the never-published case must contribute its whole index, matching what
    // `page` lists. Measured live: `snes` had 3,677 items and no record, so a strict answer
    // was short by exactly 3,677 while the listing showed all of them.
    const catalogue = new IndexCatalogue(fakeStore({ gb: GB }), publishes({ gb: [1, 3] }));
    assert.deepEqual(await catalogue.externalIds("gb"), ["game.gb.1", "game.gb.3"]);

    const unpublished = new IndexCatalogue(fakeStore({ gb: GB }), publishes({ gb: null }));
    assert.deepEqual(await unpublished.externalIds("gb"), [
      "game.gb.1",
      "game.gb.2",
      "game.gb.3",
      "game.gb.4",
    ]);
  });

  it("stays cheap when nothing is filtered", async () => {
    // The unfiltered path must not walk the platform: it asks for the window and returns.
    const asked: Array<[string, number, number]> = [];
    const store = fakeStore({ gb: GB });
    const spy = {
      ...store,
      platforms: async () => [{ ...META, slug: "gb", label: "GB", games: 4, records: 4 }],
      games: async (slug: string, offset: number, limit: number) => {
        asked.push([slug, offset, limit]);
        return GB.slice(offset, offset + limit);
      },
    } as unknown as IndexStore;
    const catalogue = new IndexCatalogue(spy, publishes({ gb: null }));
    await catalogue.page({ platformSlug: "gb", offset: 2, limit: 2 });
    assert.deepEqual(asked, [["gb", 2, 2]], "a direct window read, not a walk from zero");
  });
});

describe("a lookup by hash answers only what a client can download", () => {
  // A hash names one dump. A 1G1R variant publish left out has no Ether item, so its download has
  // nothing behind it: found live as a translation found by its DAT SHA-1 whose content answered 500.
  function hashed(platforms: Record<string, StoredGame[]>): IndexStore {
    const at = (match: (game: StoredGame) => boolean) => {
      for (const [slug, games] of Object.entries(platforms)) {
        const gameId = games.findIndex(match);
        if (gameId >= 0) return { slug, gameId };
      }
      return null;
    };
    return {
      ...fakeStore(platforms),
      bySha1: async (sha1: string) => at((game) => game.parts[0]!.sha1 === sha1),
      byCrc32: async (crc32: string) => at((game) => game.parts[0]!.crc32 === crc32),
    } as unknown as IndexStore;
  }

  it("does not identify a variant 1G1R left unpublished", async () => {
    const catalogue = new IndexCatalogue(hashed({ gb: GB }), publishes({ gb: [1, 3] }));
    assert.equal(await catalogue.bySha1(GB[1]!.parts[0]!.sha1!), null, "by SHA-1");
    assert.equal(await catalogue.byCrc32(GB[1]!.parts[0]!.crc32!, 1024), null, "by CRC-32");
    assert.equal((await catalogue.bySha1(GB[0]!.parts[0]!.sha1!))?.title, "Alpha (USA)", "the kept game still answers");
  });

  it("identifies any game of a platform that never published", async () => {
    // With no record the platform is served from its index whole, so its lookups agree with its listing.
    const catalogue = new IndexCatalogue(hashed({ gb: GB }), publishes({ gb: null }));
    assert.equal((await catalogue.bySha1(GB[1]!.parts[0]!.sha1!))?.title, "Alpha (Japan)");
  });
});

describe("a listed game", () => {
  it("carries the kind of release the catalogue classed it as", async () => {
    // A client is told it in the game's tags (`romm/payload.ts`, `tagsIn`): a RetroAchievements hack's
    // name does not say it is one.
    const hack: StoredGame = { ...stored(5, "SMW - World's Hardest Hack (Sweetdude)"), kind: "hack" };
    const catalogue = new IndexCatalogue(fakeStore({ snes: [hack, stored(6, "Super Mario World (USA)")] }), publishes({ snes: null }));
    const page = await catalogue.page({ platformSlug: "snes", offset: 0, limit: 50 });
    assert.deepEqual(page.items.map((game) => game.kind), ["hack", undefined]);
  });
});
