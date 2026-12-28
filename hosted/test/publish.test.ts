// Publishing the catalogue into Ether's item store.
//
// The two properties that matter are the ones a rebuild exposes: a no-op rebuild
// writes nothing, and a removal actually removes. Both depend on the record of what
// was published last time, because Ether's item store cannot be asked "which of mine
// are gone?" — it pages and does not filter (ask C, docs/upstream/hosted-support.md).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { ART_SOURCE } from "../src/sources/artwork.ts";
import { withBoxArt, withMetadata } from "./covers.ts";
import { PublishedHashes } from "../src/intake/published-hashes.ts";
import { CLONE_LIST_SOURCE, CLONE_LISTS, cloneListDueKey, cloneListKey, cloneListUrl, parseCloneList, saveCloneList } from "../src/sources/clonelists.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { Publisher, publishKey, publishRevKey } from "../src/intake/publish.ts";
import { IndexStore } from "../src/sources/store.ts";
import { KIND_KEY, LIBRARY_KEY } from "../src/library.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { clearParsedBuckets, CollectionIndexer } from "../src/providers/collections.ts";
import type { PlatformMeta, StoredGame } from "../src/sources/store.ts";

const META: PlatformMeta = {
  blob: undefined as never, // a fake store's record: no blob is read
  slug: "gb",
  label: "Game Boy",
  games: 3,
  records: 3,
  shaShards: 1,
  crcShards: 1,
  gameShards: 1,
  idBuckets: [0],
  source: { url: "https://example.test/gb.xml", authority: "mame", license: "BSD-3-Clause", header: "MAME" },
  builtAt: "2026-11-15T00:00:00Z",
  rejected: 0,
};

function stored(id: number, title: string): StoredGame {
  return {
    id,
    title,
    parts: [{ rom: `${title}.bin`, size: 1024, sha1: "a".repeat(39) + id, crc32: "11111111", region: "USA", revision: "" }],
  };
}

/**
 * A store that answers from memory.
 *
 * The publisher only needs `platform`, `games` and `platforms`, so a fake here keeps
 * the test about publishing rather than about KV sharding.
 */
function fakeStore(games: StoredGame[], meta: PlatformMeta = META): IndexStore {
  const wroteSearch = new Set<string>();
  return {
    // Publish writes the search index from the games it already holds, and refuses the
    // "unchanged" shortcut when one is missing — so the double has to record that it wrote.
    writeSearch: async () => {
      wroteSearch.add(String(0));
    },
    platform: async () => meta,
    games: async (_slug: string, offset: number, limit: number) => games.slice(offset, offset + limit),
    platforms: async () => [meta],
    meta: async () => ({ version: 1, builtAt: "", platforms: { [meta.slug]: {} } }),
  } as unknown as IndexStore;
}

describe("the published fingerprint", () => {
  it("rewrites when the declared field set grows, even with identical ids", async () => {
    // A plugin update that declares more fields changes neither the ids nor the ingest generation,
    // so without this an install kept serving the old field set for ever, and the new facet was
    // empty with nothing to explain it. Measured on a live install: adding `platform` changed
    // nothing until the published record was cleared by hand.
    const host = new MemoryHost();
    const store = fakeStore([stored(1, "Alpha"), stored(2, "Beta")]);
    const publisher = new Publisher(host, store);

    const first = await publisher.publish("gb");
    assert.equal(first.unchanged, false);

    // Same ids, same builtAt: "nothing to do" on the old rule.
    const second = await publisher.publish("gb");
    assert.equal(second.unchanged, true, "an unchanged publish must stay cheap");

    // A record written by a build that declared fewer fields.
    const key = publishKey("gb");
    const record = JSON.parse((await host.kv.get(key)) ?? "{}") as Record<string, unknown>;
    await host.kv.put(key, JSON.stringify({ ...record, shape: "platformSlug,size" }));
    await host.kv.put(publishRevKey("gb"), "edited-1"); // as a real write would

    const third = await publisher.publish("gb");
    assert.equal(third.unchanged, false, "a changed field set must be written out");
  });
});

describe("the publish status", () => {
  it("counts each platform's games without reading its record, and by its record when no revision is held", async () => {
    const host = new MemoryHost();
    const publisher = new Publisher(host, fakeStore([stored(1, "Alpha"), stored(2, "Beta")]));
    await publisher.publish("gb");
    const read: string[] = [];
    const get = host.kv.get.bind(host.kv);
    host.kv.get = (key) => {
      read.push(key);
      return get(key);
    };
    assert.deepEqual((await publisher.status()).listed, { gb: 2 });
    assert.ok(!read.includes(publishKey("gb")), read.join());
    await host.kv.delete(publishRevKey("gb"));
    assert.deepEqual((await publisher.status()).listed, { gb: 2 });
  });
});

describe("publishing a platform", () => {
  const games = [stored(1, "Alpha"), stored(2, "Beta"), stored(3, "Gamma")];

  it("writes the games, with no container above them", async () => {
    const host = new MemoryHost();
    const publisher = new Publisher(host, fakeStore(games));

    const result = await publisher.publish("gb");
    assert.equal(result.items, 3, "three games, and nothing else");
    assert.equal(result.unchanged, false);

    const items = host.storedItems(KIND_KEY);
    assert.equal(items.length, 3);
    assert.deepEqual(items.map((item) => item.id).sort(), ["game.gb.1", "game.gb.2", "game.gb.3"]);
    for (const item of items) {
      assert.equal(item.parentId, undefined, "a flat kind has no parents");
      assert.equal(item.fields?.platformSlug, "gb");
    }
  });

  it("records what it published, so a later pass can spot removals", async () => {
    const host = new MemoryHost();
    await new Publisher(host, fakeStore(games)).publish("gb");
    const raw = await host.kv.get(publishKey("gb"));
    assert.ok(raw);
    const record = JSON.parse(raw) as { ids: string[]; games: number };
    assert.equal(record.games, 3);
    assert.deepEqual(record.ids, ["game.gb.1", "game.gb.2", "game.gb.3"]);
  });

  it("writes nothing when the catalogue has not changed", async () => {
    const host = new MemoryHost();
    const publisher = new Publisher(host, fakeStore(games));
    await publisher.publish("gb");
    const upserts = host.calls.upserts;

    const again = await publisher.publish("gb");
    assert.equal(again.unchanged, true);
    assert.equal(again.items, 0);
    assert.equal(host.calls.upserts, upserts, "a no-op rebuild must not re-upsert 126k items");
  });

  it("re-publishes when a game changed, because the ids are the same and the item is not", async () => {
    const host = new MemoryHost();
    await new Publisher(host, fakeStore(games)).publish("gb");
    const before = host.calls.upserts;

    // Same ids, different titles — a DAT revision that renamed a label. Comparing ids
    // alone would skip this and the console would show the old names forever.
    const renamed = [stored(1, "Alpha"), stored(2, "Beta"), stored(3, "Gamma (Rev 1)")];
    const newer = { ...META, builtAt: "2026-11-16T00:00:00Z" };
    await new Publisher(host, fakeStore(renamed, newer)).publish("gb");
    assert.ok(host.calls.upserts > before, "a new ingest generation must be published");
    assert.equal(
      host.storedItems(KIND_KEY).find((item) => item.id === "game.gb.3")?.title,
      "Gamma (Rev 1)",
    );
  });
});

describe("removals", () => {
  it("deletes the items that are no longer in the catalogue", async () => {
    const host = new MemoryHost();
    const before = [stored(1, "Alpha"), stored(2, "Beta"), stored(3, "Gamma")];
    await new Publisher(host, fakeStore(before)).publish("gb");

    // The new DAT dropped Gamma.
    const after = [stored(1, "Alpha"), stored(2, "Beta")];
    const result = await new Publisher(host, fakeStore(after, { ...META, games: 2 })).publish("gb");

    assert.equal(result.removed, 1);
    assert.deepEqual(
      host.storedItems(KIND_KEY).map((item) => item.id).sort(),
      ["game.gb.1", "game.gb.2"],
    );
  });

  it("deletes a container left by the two-level kind", async () => {
    // The kind was platform (container) → game until v0.17.0, so an index published before then
    // holds `platform.gb`. It is in the recorded list and not in the new one, so the first
    // publish after the change removes it — the migration, rather than a procedure.
    const host = new MemoryHost();
    await host.kv.put(publishKey("gb"), JSON.stringify({
      ids: ["platform.gb", "game.gb.1"],
      games: 1,
      builtAt: "2026-11-16T00:00:00Z",
      at: "2026-11-16T00:00:00Z",
    }));

    const stale = { id: "platform.gb", kind: KIND_KEY, level: "platform", title: "Game Boy" };
    host.storedItems(KIND_KEY).push(stale as never);

    const result = await new Publisher(host, fakeStore([stored(1, "Alpha")])).publish("gb");
    assert.equal(result.removed, 1, "the old container is deleted");
    assert.deepEqual(
      host.storedItems(KIND_KEY).map((item) => item.id),
      ["game.gb.1"],
    );
  });

  it("empties a platform and removes it only when unpinned", async () => {
    const host = new MemoryHost();
    await new Publisher(host, fakeStore([stored(1, "Alpha")])).publish("gb");

    // Every game gone. With no container, an empty catalogue is genuinely empty.
    const emptied = await new Publisher(host, fakeStore([], { ...META, games: 0, builtAt: "2026-11-16T00:00:00Z" })).publish("gb");
    assert.equal(emptied.removed, 1, "the game goes");
    assert.deepEqual(host.storedItems(KIND_KEY), []);

    // Unpinned is a different act, and there is now nothing left for it to delete.
    assert.equal(await new Publisher(host, fakeStore([])).removePlatform("gb"), 0);
  });

  it("does not delete anything when it has no record of a previous publish", async () => {
    const host = new MemoryHost();
    // A fresh install publishes over a store that may hold items from an older
    // install; refusing to guess is the only safe reading of "we cannot list it".
    await host.kv.put(publishKey("gb"), "{not json");
    const result = await new Publisher(host, fakeStore([stored(1, "Alpha")])).publish("gb");
    assert.equal(result.removed, 0);
    assert.equal(host.calls.deletes, 0);
  });
});

describe("metadata enrichment", () => {
  it("puts the year on the envelope and the genre in the fields", async () => {
    // `year` cannot be a declared field — Ether rejects that name because the envelope owns it —
    // so it has to travel as `year`, which is what the console's facet reads.
    const host = new MemoryHost();
    const meta = await withMetadata(host, META, { 1: { openvgdb: { year: 1991, genres: ["Platform"] } } });
    await new Publisher(host, fakeStore([stored(1, "Alpha")], meta)).publish("gb");

    const item = host.storedItems(KIND_KEY).find((entry) => entry.title === "Alpha");
    assert.equal(item?.year, 1991);
    assert.deepEqual(item?.fields?.genre, ["Platform"]);
  });

  it("publishes correctly with no metadata at all", async () => {
    // The state of a platform the install imported itself: enrichment is optional, and asking must
    // not fail.
    const host = new MemoryHost();
    const result = await new Publisher(host, fakeStore([stored(1, "Alpha")])).publish("gb");
    assert.equal(result.items, 1);
    const item = host.storedItems(KIND_KEY)[0];
    assert.equal(item?.year, undefined);
    assert.equal(item?.fields?.genre, undefined);
  });

  it("survives an unreadable metadata file rather than failing the publish", async () => {
    const host = new MemoryHost();
    const meta: PlatformMeta = { ...META, metadata: { ref: await new BlobStore(host, LIBRARY_KEY).putText("gb.metadata.json", "{not json\n"), bytes: 10, games: 1 } };
    const result = await new Publisher(host, fakeStore([stored(1, "Alpha")], meta)).publish("gb");
    assert.equal(result.items, 1, "a decoration source must not cost the catalogue");
  });
});

describe("one game, one ROM", () => {
  /** A host whose settings say what the test wants, since publish reads them once. */
  function hostWithCatalogue(catalogue: Record<string, unknown>): MemoryHost {
    const host = new MemoryHost();
    host.settings.get = () => catalogue;
    return host;
  }

  const GAMES = [stored(1, "Sonic (USA)"), stored(2, "Sonic (Japan)"), stored(3, "Sonic 2 (USA)")];

  it("publishes every regional variant when the setting is off", async () => {
    const host = hostWithCatalogue({});
    const result = await new Publisher(host, fakeStore(GAMES)).publish("gb");
    assert.equal(result.items, 3);
  });

  it("publishes one variant per title when the setting is on", async () => {
    const host = hostWithCatalogue({ oneGameOneRomEnabled: true });
    const result = await new Publisher(host, fakeStore(GAMES)).publish("gb");
    assert.equal(result.items, 2, "Sonic collapses; Sonic 2 is a different game");
    const titles = host.storedItems(KIND_KEY).map((item) => item.title);
    assert.ok(titles.includes("Sonic (USA)"), `kept the wrong variant: ${titles.join(", ")}`);
    assert.ok(!titles.includes("Sonic (Japan)"));
  });

  it("rewrites when the setting is toggled, even though no id or title moved", async () => {
    // The whole reason the published record carries a selection fingerprint. `builtAt`, the
    // field shape and the id list are all identical across the toggle, so without it publish
    // would answer "unchanged" and the setting would appear to do nothing until the next DAT
    // revision — the same failure `shape` was added to prevent.
    const host = hostWithCatalogue({});
    const publisher = new Publisher(host, fakeStore(GAMES));
    await publisher.publish("gb");

    host.settings.get = () => ({ oneGameOneRomEnabled: true });
    const second = await publisher.publish("gb");
    assert.equal(second.unchanged, false, "turning it on must take effect");
    assert.equal(second.items, 2);

    host.settings.get = () => ({});
    const third = await publisher.publish("gb");
    assert.equal(third.unchanged, false, "and turning it off must restore the full set");
    assert.equal(third.items, 3);
  });

  it("settles once the setting stops changing", async () => {
    const host = hostWithCatalogue({ oneGameOneRomEnabled: true });
    const publisher = new Publisher(host, fakeStore(GAMES));
    await publisher.publish("gb");
    const again = await publisher.publish("gb");
    assert.equal(again.unchanged, true, "a no-op rebuild must stay cheap");
  });
});

describe("status", () => {
  it("reports how much of the catalogue is published", async () => {
    const host = new MemoryHost();
    const publisher = new Publisher(host, fakeStore([stored(1, "Alpha")]));
    assert.deepEqual(await publisher.status(), { published: 0, total: 1, games: 0, listed: {} });
    await publisher.publish("gb");
    assert.deepEqual(await publisher.status(), { published: 1, total: 1, games: 1, listed: { gb: 1 } });
  });
});

describe("a curated clone list arriving", () => {
  // A list merging `Beta` into `Alpha`. It leaves every id and `builtAt` alone, so without a fingerprint
  // for it the publish is skipped and the list never used. Only 1G1R reads it.
  const list = parseCloneList({
    description: { name: "Game Boy fixture" },
    variants: [{ group: "Alpha", titles: [{ searchTerm: "Alpha" }, { searchTerm: "Beta" }] }],
  });

  for (const enabled of [true, false]) {
    it(enabled ? "republishes the platform with 1G1R on" : "changes nothing with 1G1R off", async () => {
      const host = new MemoryHost();
      host.settings.get = () => ({ oneGameOneRomEnabled: enabled });
      const publisher = new Publisher(host, fakeStore([stored(1, "Alpha"), stored(2, "Beta"), stored(3, "Gamma")]));
      assert.equal((await publisher.publish("gb")).unchanged, false, "the first publish writes");
      assert.equal((await publisher.publish("gb")).unchanged, true, "nothing changed, so nothing is rewritten");

      await saveCloneList(host.kv, new BlobStore(host, LIBRARY_KEY), "gb", list);
      assert.equal((await publisher.publish("gb")).unchanged, !enabled);
      assert.equal((await publisher.publish("gb")).unchanged, true, "and then it settles");
    });
  }
});

describe("a platform whose list is not stored yet", () => {
  // As after an upgrade that reads new lists, or a new install.
  const url = cloneListUrl({ folder: "clonelists", name: CLONE_LISTS.gb! }, CLONE_LIST_SOURCE.ref);
  const list = { variants: [{ group: "Alpha", titles: [{ searchTerm: "Alpha" }, { searchTerm: "Beta" }] }] };
  const hostOf = (enabled: boolean, network = { [url]: { bytes: utf8Encode(JSON.stringify(list)), contentType: "application/json" } }): MemoryHost => {
    const host = new MemoryHost({ network });
    host.settings.get = () => ({ oneGameOneRomEnabled: enabled });
    return host;
  };
  const games = [stored(1, "Alpha"), stored(2, "Beta"), stored(3, "Gamma")];

  it("fetches it before the first choice, so no copy is listed meanwhile", async () => {
    const host = hostOf(true);
    await new Publisher(host, fakeStore(games)).publish("gb");
    assert.deepEqual(host.storedItems(KIND_KEY).map((item) => item.id).sort(), ["game.gb.1", "game.gb.3"]);
  });

  it("is left as it is while a list it was chosen with is gone and cannot be fetched", async () => {
    const host = hostOf(true);
    const ids = () => host.storedItems(KIND_KEY).map((item) => item.id).sort();
    const publisher = new Publisher(host, fakeStore(games));
    await publisher.publish("gb");
    const fetch = host.http.fetch.bind(host.http);
    host.http.fetch = async (request) => ({ ...(await fetch(request)), status: 503 });
    // As an upgrade leaves it, and as the cache's sweep does.
    const ref = (await host.kv.get(cloneListKey("gb")))!;
    await host.kv.delete(cloneListKey("gb"));
    await assert.rejects(publisher.publish("gb"), /could not be fetched/);
    await host.kv.put(cloneListKey("gb"), ref);
    await host.cache.delete!(ref);
    await assert.rejects(publisher.publish("gb"), /could not be fetched/);
    assert.deepEqual(ids(), ["game.gb.1", "game.gb.3"]);
    host.http.fetch = fetch;
    await host.kv.delete(cloneListDueKey("gb"));
    assert.equal((await publisher.publish("gb")).unchanged, true);
  });

  it("is published without it when it cannot be fetched, and asks for none with 1G1R off", async () => {
    const host = hostOf(true, {});
    assert.equal((await new Publisher(host, fakeStore(games)).publish("gb")).unchanged, false);
    assert.equal(host.storedItems(KIND_KEY).length, 3);
    const off = hostOf(false);
    await new Publisher(off, fakeStore(games)).publish("gb");
    assert.equal(await off.kv.get(cloneListKey("gb")), null);
  });
});

describe("preferring complete editions", () => {
  it("lists the edition in place of the games it holds, and puts them back when turned off", async () => {
    const list = parseCloneList({
      variants: [
        { group: "Alpha", titles: [{ searchTerm: "Alpha" }], supersets: [{ searchTerm: "Omega" }] },
        { group: "Beta", titles: [{ searchTerm: "Beta" }], supersets: [{ searchTerm: "Omega" }] },
      ],
    });
    const host = new MemoryHost();
    let on = true;
    host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomPreferComplete: on });
    await saveCloneList(host.kv, new BlobStore(host, LIBRARY_KEY), "gb", list);
    const publisher = new Publisher(host, fakeStore([stored(1, "Alpha"), stored(2, "Beta"), stored(3, "Gamma"), stored(4, "Omega")]));
    const listed = () => host.storedItems(KIND_KEY).map((item) => item.id).sort();
    await publisher.publish("gb");
    assert.deepEqual(listed(), ["game.gb.3", "game.gb.4"]);
    on = false;
    await publisher.publish("gb");
    assert.deepEqual(listed(), ["game.gb.1", "game.gb.2", "game.gb.3", "game.gb.4"]);
  });

  // Each game alone in its group, so nothing but the edition makes either worth asking about.
  for (const [name, inSets, expected] of [
    ["an edition the sets hold", ["Alpha", "Omega"], ["game.gb.4"]],
    ["no edition the sets do not hold", ["Alpha"], ["game.gb.1", "game.gb.4"]],
  ] as const) {
    it(`lists ${name} in the game's place, by the set index`, async () => {
      const host = new MemoryHost();
      host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomPreferComplete: true });
      const list = parseCloneList({ variants: [{ group: "Alpha", titles: [{ searchTerm: "Alpha" }], supersets: [{ searchTerm: "Omega" }] }] });
      await saveCloneList(host.kv, new BlobStore(host, LIBRARY_KEY), "gb", list);
      clearParsedBuckets();
      const files = ["Other", ...inSets].map((title) => ({ name: `${title}.zip`, size: 5 }));
      await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build("gb", [{ identifier: "nointro-gb", files }] as never);
      await new Publisher(host, fakeStore([stored(1, "Alpha"), stored(4, "Omega")])).publish("gb");
      assert.deepEqual(host.storedItems(KIND_KEY).map((item) => item.id).sort(), expected);
    });
  }
});

describe("moving the cover source (ADR-0029)", () => {
  const games = [stored(1, "Alpha"), stored(2, "Beta"), stored(3, "Gamma")];

  it("rewrites exactly the items whose cover moved, on the next publish, without a re-import", async () => {
    const host = new MemoryHost();
    const publisher = new Publisher(host, fakeStore(games, await withBoxArt(host, META, { 1: "Alpha.png", 2: "Beta.png" })));
    await publisher.publish("gb");
    const art = host.storedItems(KIND_KEY).find((item) => item.id === "game.gb.1")?.art;
    assert.match(JSON.stringify(art), /raw\.githubusercontent\.com\/libretro-thumbnails\/Nintendo_-_Game_Boy\/HEAD\/Named_Boxarts\/Alpha\.png/);

    // What an install published before the move looks like: a record with no `art` fingerprint,
    // and Ether holding different (libretro) covers for the two games that have one.
    const key = publishKey("gb");
    const record = JSON.parse((await host.kv.get(key))!) as Record<string, unknown>;
    delete record.art;
    await host.kv.put(key, JSON.stringify(record));
    const hashes = new PublishedHashes(host);
    const held = (await hashes.read("gb"))!;
    held.set("game.gb.1", "libretro-era");
    held.set("game.gb.2", "libretro-era");
    await hashes.write("gb", held);

    const upserted: string[] = [];
    const upsert = host.kinds!.upsert.bind(host.kinds);
    host.kinds!.upsert = (kind, items) => {
      upserted.push(...items.map((item) => item.id));
      return upsert(kind, items);
    };
    const moved = await publisher.publish("gb");
    assert.equal(moved.unchanged, false, "same ids and builtAt, but the cover source moved");
    assert.deepEqual(upserted.sort(), ["game.gb.1", "game.gb.2"], "Gamma has no cover and is not rewritten");
    assert.equal(moved.art, ART_SOURCE);

    const again = await publisher.publish("gb");
    assert.equal(again.unchanged, true, "and then it settles");
  });
});
