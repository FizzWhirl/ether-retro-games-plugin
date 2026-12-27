// The archive.org provider.
//
// The query shapes are not preferences — they are the measured ones from
// docs/archive-search.md, and two of them are counter-intuitive enough that a
// reasonable person would "fix" them back into uselessness:
//
//   * **No platform clause.** Adding the console name dropped recall from 10/10 to
//     3/10, because the console is not in the title.
//   * **The wrapper exclusion is the biggest single win.** `subject:no-intro` items
//     are 100% `.7z`/`.zip` wrappers; direct ROMs live in the redump and
//     softwarecapsules families.
//
// So both are asserted here, with the reason, so the next person to tidy the query
// sees why it looks the way it does.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ArchiveOrgProvider,
  downloadUrl,
  gameQuery,
  opticalQuery,
  parseMetadata,
  parseSearch,
  searchTokens,
  searchUrl,
  servable,
} from "../src/providers/archiveorg.ts";
import {
  ENTRY_BYTES,
  FILES_TTL_MS,
  FilesCache,
  SHARDS,
  SHARD_BYTES,
  pointerKey,
  shardOf,
} from "../src/providers/files-cache.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

describe("the query", () => {
  it("searches the title and never the platform", () => {
    const query = gameQuery("Tetris (World)");
    assert.match(query, /title:\(tetris\)/);
    assert.doesNotMatch(query, /Game Boy|gameboy/);
  });

  it("leaves region and revision out, because they cost every result", () => {
    // Measured against live archive.org: `title:(Clay Fighter USA)` returns 0 and
    // `title:(Clay Fighter)` returns 4, for an item titled "Clay Fighter (U) [h2C]".
    // The digest settles identity, so the query only has to find candidates.
    assert.equal(gameQuery("Clay Fighter (USA)"), gameQuery("Clay Fighter"));
    // A hyphen becomes a separator: `title:(f zero)` and `title:(f-zero)` both return
    // 18 results live, so the split costs nothing.
    assert.match(gameQuery("F-Zero (USA) (Rev 1)"), /title:\(f zero\)/);
  });

  it("excludes archive wrappers, which are servable-but-unusable", () => {
    assert.match(gameQuery("Tetris"), /-format:\(7z OR zip OR rar\)/);
  });

  it("stays inside mediatype software", () => {
    assert.match(gameQuery("Tetris"), /mediatype:software/);
  });

  it("puts the optical formats first for a disc platform", () => {
    assert.match(opticalQuery("Wipeout"), /format:\(iso OR cue OR bin\)/);
  });

  it("drops punctuation and refuses a title with no words left", () => {
    assert.deepEqual(searchTokens("Tetris  (World) [Rev 1]"), ["tetris"]);
    assert.deepEqual(searchTokens("Clay Fighter (USA)"), ["clay", "fighter"]);
    assert.throws(() => gameQuery("(USA)"), /no searchable tokens/);
  });

  it("asks for the fields it needs, including the title", () => {
    const url = searchUrl(gameQuery("Tetris"), 5);
    const params = new URL(url).searchParams;
    assert.equal(params.get("output"), "json");
    assert.equal(params.get("rows"), "5");
    // `fl[]` truncation can drop one tail row, so the title is requested as well.
    // The dates are here so the collection index can prefer the newest build of a set
    // whose identifier carries no date of its own. `files_count` orders a set index's reads,
    // biggest set first (ADR-0023).
    assert.deepEqual(params.getAll("fl[]"), [
      "identifier",
      "title",
      "format",
      "size",
      "publicdate",
      "addeddate",
      "files_count",
    ]);
  });
});

describe("reading the answers", () => {
  it("keeps a row without a title, because fl[] truncation is a truncation not a miss", () => {
    const items = parseSearch({ response: { docs: [{ identifier: "a" }, { identifier: "b" }] } });
    assert.deepEqual(items, [
      { identifier: "a", title: "" },
      { identifier: "b", title: "" },
    ]);
  });

  it("drops a row without an identifier, which is unusable", () => {
    assert.deepEqual(parseSearch({ response: { docs: [{ title: "orphan" }] } }), []);
  });

  it("survives a response that is not a search result", () => {
    assert.deepEqual(parseSearch(null), []);
    assert.deepEqual(parseMetadata({}), []);
  });

  it("reads file sizes and the digests archive.org publishes", () => {
    const files = parseMetadata({
      files: [
        { name: "a.bin", size: "1024", format: "Binary", sha1: "A".repeat(40), md5: "b".repeat(32), crc32: "c1c2c3c4" },
        { name: "" },
      ],
    });
    // Sizes arrive as strings; digests are lowered and width-checked.
    assert.deepEqual(files, [
      {
        name: "a.bin",
        size: 1024,
        format: "Binary",
        sha1: "a".repeat(40),
        md5: "b".repeat(32),
        crc32: "c1c2c3c4",
      },
    ]);
  });

  it("treats a malformed digest as absent, not as a digest that never matches", () => {
    const [file] = parseMetadata({
      files: [{ name: "a.bin", size: "1", sha1: "UNKNOWN", md5: "abc", crc32: "" }],
    });
    assert.equal(file?.sha1, "");
    assert.equal(file?.md5, "");
    assert.equal(file?.crc32, "");
  });
});

describe("candidate URLs", () => {
  it("escapes each segment but keeps the path", () => {
    assert.equal(
      downloadUrl("my item", "sub dir/game name.bin"),
      "https://archive.org/download/my%20item/sub%20dir/game%20name.bin",
    );
  });

  it("refuses a wrapper as a direct download", () => {
    assert.equal(servable("game.bin"), true);
    assert.equal(servable("game.iso"), true);
    assert.equal(servable("game.zip"), false);
    assert.equal(servable("game.7z"), false);
  });
});

describe("discovery", () => {
  const SEARCH = JSON.stringify({
    response: {
      docs: [
        { identifier: "item-1", title: "Game (USA)" },
        { identifier: "item-2", title: "Game (Europe)" },
      ],
    },
  });

  function host(files: Record<string, unknown>) {
    const network: Record<string, { bytes: Uint8Array; contentType?: string }> = {};
    for (const [identifier, body] of Object.entries(files)) {
      network[`https://archive.org/metadata/${identifier}`] = {
        bytes: utf8Encode(JSON.stringify(body)),
        contentType: "application/json",
      };
    }
    const h = new MemoryHost({ network });
    const original = h.http.fetch.bind(h.http);
    h.http.fetch = (request) => {
      if (request.url.startsWith("https://archive.org/advancedsearch.php")) {
        return { status: 200, headers: { "content-type": "application/json" }, body: SEARCH };
      }
      return original(request);
    };
    return h;
  }

  it("matches the wanted file by base name, case-insensitively", async () => {
    const h = host({
      "item-1": { files: [{ name: "sub/Game.BIN", size: "1024" }, { name: "readme.txt", size: "10" }] },
      "item-2": { files: [{ name: "other.bin", size: "1024" }] },
    });
    const candidates = await new ArchiveOrgProvider(h).candidates("Game (USA)", "game.bin");

    assert.deepEqual(candidates, [
      {
        url: "https://archive.org/download/item-1/sub/Game.BIN",
        name: "Game.BIN",
        identifier: "item-1",
        size: 1024,
        sha1: "",
        md5: "",
        crc32: "",
      },
    ]);
  });

  it("carries the published digests to the resolver, which is what makes tier 1 possible", async () => {
    const h = host({
      "item-1": { files: [{ name: "game.bin", size: "8", sha1: "a".repeat(40), crc32: "11111111" }] },
    });
    const [candidate] = await new ArchiveOrgProvider(h).candidates("Game", "game.bin");
    assert.equal(candidate?.sha1, "a".repeat(40));
    assert.equal(candidate?.crc32, "11111111");
  });

  it("never offers a wrapper, even when the name matches inside one", async () => {
    const h = host({ "item-1": { files: [{ name: "game.zip", size: "1024" }] } });
    assert.deepEqual(await new ArchiveOrgProvider(h).candidates("Game", "game.zip"), []);
  });

  it("keeps searching when one item cannot be read", async () => {
    const h = host({
      "item-1": { files: [{ name: "game.bin", size: "1024" }] },
      // item-2 is absent from the network, so its metadata call 404s.
    });
    const candidates = await new ArchiveOrgProvider(h).candidates("Game", "game.bin");
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]?.identifier, "item-1");
  });

  it("runs both passes for an optical platform and deduplicates", async () => {
    let searches = 0;
    const h = host({ "item-1": { files: [{ name: "game.iso", size: "1024" }] } });
    const original = h.http.fetch.bind(h.http);
    h.http.fetch = (request) => {
      if (request.url.startsWith("https://archive.org/advancedsearch.php")) {
        searches += 1;
        assert.match(decodeURIComponent(request.url), /format:\(iso OR cue OR bin\)|mediatype:software/);
        return { status: 200, headers: {}, body: SEARCH };
      }
      return original(request);
    };

    const candidates = await new ArchiveOrgProvider(h).candidates("Wipeout", "game.iso", { optical: true });
    assert.equal(searches, 2, "one optical pass and one general pass");
    assert.equal(candidates.length, 1, "the same item from both passes appears once");
  });
});

describe("the item file-list cache", () => {
  // `/metadata/{id}` returns the whole item — measured at 523 KB for 1,905 files — and a resolve
  // that examines ten candidates pays for ten inside a five-second deadline. An item's file list
  // is effectively immutable between publications, so the second ask is wasted by definition.
  const METADATA = (id: string) => `https://archive.org/metadata/${id}`;
  const listing = (names: string[]): string =>
    JSON.stringify({
      files: names.map((name, index) => ({
        name,
        size: String(1024 + index),
        sha1: "a".repeat(40),
        crc32: "b".repeat(8),
        mtime: "1700000000",
        source: "original",
        format: "Game Boy",
      })),
    });

  it("asks archive.org once and answers from the cache after that", async () => {
    const host = new MemoryHost({
      network: { [METADATA("item-one")]: { bytes: utf8Encode(listing(["a.gb", "b.gb"])) } },
    });
    let reads = 0;
    const original = host.http.fetch.bind(host.http);
    host.http.fetch = (request) => {
      if (request.url === METADATA("item-one")) reads += 1;
      return original(request);
    };
    const provider = new ArchiveOrgProvider(host);

    assert.equal((await provider.files("item-one")).length, 2);
    const second = await provider.files("item-one");
    assert.deepEqual(second.map((file) => file.name), ["a.gb", "b.gb"]);
    assert.equal(reads, 1, "the second answer came from the cache");
    assert.equal(second[0]?.md5, "", "a cached file has the full shape, with what was not kept empty");
  });

  it("keeps a fixed number of KV keys however many items it has seen", async () => {
    // One KV key per item would share the 10,000-key limit with saves; the cache must not.
    const network: Record<string, { bytes: Uint8Array }> = {};
    for (let i = 0; i < 200; i += 1) network[METADATA(`item-${i}`)] = { bytes: utf8Encode(listing([`${i}.gb`])) };
    const host = new MemoryHost({ network });
    const provider = new ArchiveOrgProvider(host);
    for (let i = 0; i < 200; i += 1) await provider.files(`item-${i}`);
    const keys = await host.kv.list("");
    assert.ok(keys.length <= SHARDS, `${keys.length} KV keys for 200 items`);
  });

  it("stores only the four fields matching needs", async () => {
    const host = new MemoryHost({
      network: { [METADATA("item-two")]: { bytes: utf8Encode(listing(["c.gb"])) } },
    });
    await new ArchiveOrgProvider(host).files("item-two");
    const files = await new FilesCache(host).get("item-two");
    assert.deepEqual(Object.keys(files?.[0] ?? {}).sort(), ["crc32", "name", "sha1", "size"]);
  });

  it("expires a listing rather than serving it for ever", async () => {
    const host = new MemoryHost({
      network: { [METADATA("item-three")]: { bytes: utf8Encode(listing(["d.gb"])) } },
    });
    // An entry written a day and a minute ago.
    const then = Date.now() - FILES_TTL_MS - 60_000;
    await new FilesCache(host, { now: () => then }).put("item-three", [{ name: "stale.gb", size: 1, sha1: "", crc32: "" }]);
    const files = await new ArchiveOrgProvider(host).files("item-three");
    assert.deepEqual(files.map((file) => file.name), ["d.gb"], "the expired entry was re-read");
  });

  it("treats a corrupt shard as a miss, never as an empty item", async () => {
    // A cached `[]` would read as "this item holds nothing" and lose a set silently.
    const host = new MemoryHost({
      network: { [METADATA("item-four")]: { bytes: utf8Encode(listing(["e.gb"])) } },
    });
    await host.kv.put(pointerKey(shardOf("item-four")), "blob:not-a-real-ref");
    const files = await new ArchiveOrgProvider(host).files("item-four");
    assert.equal(files.length, 1);
  });

  it("does not store a listing too large to be worth the space", async () => {
    const many = Array.from({ length: 4001 }, (_, at) => `${"x".repeat(60)}-${at}.gb`);
    assert.ok(JSON.stringify(many).length > ENTRY_BYTES / 2);
    const host = new MemoryHost({
      network: { [METADATA("item-five")]: { bytes: utf8Encode(listing(many)) } },
    });
    await new ArchiveOrgProvider(host).files("item-five");
    assert.equal(await new FilesCache(host).get("item-five"), null);
  });

  it("drops the oldest entries when a shard is full", async () => {
    const host = new MemoryHost();
    let clock = 1_000_000;
    const cache = new FilesCache(host, { now: () => clock });
    // Identifiers that land in one shard, each listing ~100 KB, so a shard holds only a few.
    const sameShard: string[] = [];
    for (let i = 0; sameShard.length < 14; i += 1) if (shardOf(`id-${i}`) === 0) sameShard.push(`id-${i}`);
    const big = Array.from({ length: 900 }, (_, at) => ({ name: `${"y".repeat(80)}${at}`, size: at, sha1: "", crc32: "" }));
    for (const id of sameShard) {
      clock += 1000;
      await cache.put(id, big);
    }
    assert.equal(await cache.get(sameShard[0]!), null, "the oldest entry made room");
    assert.ok(await cache.get(sameShard[sameShard.length - 1]!), "the newest entry is kept");
    assert.ok(SHARD_BYTES < 14 * 100 * 1024, "the test overfills the shard");
  });
});

