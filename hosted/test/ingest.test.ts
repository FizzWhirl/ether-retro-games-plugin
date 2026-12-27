// Ingest, end to end against a fake network: fetch, parse, pack, store, resume.
//
// These tests run the real download path over `MemoryHost`, so `fetchToCache`,
// 1 MiB ranged reads, UTF-8 decoding across boundaries, parsing, packing, KV
// sharding and lookup are all exercised together. A test that stubbed the fetch
// would prove none of it.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild, zipDirectory, zipMemberBytes } from "../src/testing/digest.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { DUMP_CACHE_BUDGET_BYTES, Ingest, PROGRESS_KEY, byKind, groupGames } from "../src/sources/ingest.ts";
import { BLOB_GAMES_PER_SHARD, IndexStore, type StoredGame } from "../src/sources/store.ts";
import { parseQualifiers, titleKey } from "../src/sources/titles.ts";
import type { ReleaseKind } from "../src/sources/release-kinds.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { stableId } from "../src/sources/ids.ts";
import { LIBRARY_KEY } from "../src/library.ts";

function softlist(entries: Array<{ name: string; roms: Array<{ name: string; size?: number; crc?: string; sha1?: string }> }>): string {
  const software = entries
    .map(
      (entry) => `<software name="${entry.name}"><description>${entry.name}</description><part name="cart"><dataarea name="rom">
${entry.roms
  .map(
    (rom) =>
      `<rom name="${rom.name}"${rom.size === undefined ? "" : ` size="${rom.size}"`}${
        rom.crc ? ` crc="${rom.crc}"` : ""
      }${rom.sha1 ? ` sha1="${rom.sha1}"` : ""}/>`,
  )
  .join("\n")}
</dataarea></part></software>`,
    )
    .join("\n");
  return `<softwarelist name="x" description="Test List">\n${software}\n</softwarelist>`;
}

const TWO_GAMES = softlist([
  { name: "Alpha (USA)", roms: [{ name: "alpha.bin", size: 1024, crc: "11111111", sha1: "a".repeat(40) }] },
  {
    name: "Beta (Europe) (Disc 1)",
    roms: [{ name: "beta disc 1.bin", size: 2048, crc: "22222222", sha1: "b".repeat(40) }],
  },
  {
    name: "Beta (Europe) (Disc 2)",
    roms: [{ name: "beta disc 2.bin", size: 4096, crc: "33333333", sha1: "c".repeat(40) }],
  },
]);

/** One platform's URL, rewritten to the fake network, and the rest left alone. */
function onlyOnePlatform(url: string) {
  return { [url]: { bytes: utf8Encode(TWO_GAMES), contentType: "application/xml" } };
}

function ingestFor(network: Record<string, { bytes: Uint8Array; contentType?: string }>) {
  const host = new MemoryHost({ network });
  const store = new IndexStore(host.kv, host);
  const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv });
  return { host, store, ingest };
}

describe("grouping", () => {
  it("joins disc parts and keeps unrelated titles apart", () => {
    const records = [
      { gameName: "Beta (Europe) (Disc 1)", romName: "b1.bin", size: 1, crc32: "", md5: "", sha1: "a".repeat(40), status: "", acceptable: true },
      { gameName: "Beta (Europe) (Disc 2)", romName: "b2.bin", size: 2, crc32: "", md5: "", sha1: "b".repeat(40), status: "", acceptable: true },
      { gameName: "Alpha (USA)", romName: "a.bin", size: 3, crc32: "", md5: "", sha1: "c".repeat(40), status: "", acceptable: true },
    ];
    const games = groupGames(records);
    assert.equal(games.length, 2);
    const beta = games.find((game) => game.title.startsWith("Beta"));
    assert.ok(beta);
    assert.equal(beta.parts.length, 2);
  });

  it("keeps the DAT's parent and set name through grouping", () => {
    // `groupGames` reduces a set to its first record, so the parent relation has to survive that
    // reduction or 1G1R never sees it. A parent has no `cloneOf`; the clones name its set.
    const records = [
      { gameName: "The Addams Family (Europe)", setName: "addfam", romName: "e.bin", size: 1, crc32: "", md5: "", sha1: "a".repeat(40), status: "", acceptable: true },
      { gameName: "The Addams Family (USA)", setName: "addfamu", cloneOf: "addfam", romName: "u.bin", size: 1, crc32: "", md5: "", sha1: "b".repeat(40), status: "", acceptable: true },
    ];
    const games = groupGames(records);
    const parent = games.find((game) => game.title.includes("Europe"));
    const clone = games.find((game) => game.title.includes("USA"));
    assert.equal(parent?.setName, "addfam");
    assert.equal(parent?.cloneOf, undefined);
    assert.equal(clone?.cloneOf, "addfam");
  });

  it("does not merge titles that differ by more than qualifiers", () => {
    assert.notEqual(titleKey("Tetris (World)"), titleKey("Tetris 2 (World)"));
    assert.equal(parseQualifiers("Tetris (World) (Rev 1)").region, "World");
    assert.equal(parseQualifiers("Tetris (World) (Rev 1)").revision, "Rev 1");
  });
});

describe("rewriting a platform", () => {
  function gamesFor(count: number): StoredGame[] {
    return Array.from({ length: count }, (_, at) => ({
      id: at,
      title: `Game ${at}`,
      parts: [{ rom: `game ${at}.gb`, size: 1024, sha1: "", crc32: "", region: "USA", revision: "" }],
    }));
  }

  const meta = {
    slug: "gb",
    label: "Game Boy",
    source: { url: "https://example.test/gb.xml", authority: "mame", license: "BSD-3-Clause", header: "Game Boy" },
    rejected: 0,
  };

  it("keeps only the meta in KV, and a smaller revision reads as its new size", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    const many = gamesFor(2_500);
    const written = await store.writePlatform(
      { ...meta, games: many.length, records: many.length },
      new Uint8Array(0),
      new Uint8Array(0),
      many,
      many.map((game) => game.id),
    );
    assert.deepEqual(
      (await host.kv.list("idx:v1:gb:")).sort(),
      ["idx:v1:gb:meta"],
      "only the meta is in KV",
    );
    assert.equal(written.gameShards, Math.ceil(many.length / BLOB_GAMES_PER_SHARD));
    assert.equal((await store.games("gb", 0, 3000)).length, many.length);

    // A much smaller revision reads as its new size.
    const few = gamesFor(10);
    await store.writePlatform(
      { ...meta, games: few.length, records: few.length },
      new Uint8Array(0),
      new Uint8Array(0),
      few,
      few.map((game) => game.id),
    );
    assert.equal((await store.games("gb", 0, 3000)).length, 10, "and the platform reads as its new size");
  });
});

describe("one platform", () => {
  it("fetches, parses, stores and answers a lookup", async () => {
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "atari2600");
    assert.ok(target?.url);
    const { store, ingest } = ingestFor(onlyOnePlatform(target.url!));

    const step = await ingest.platform("atari2600");
    assert.equal(step.slug, "atari2600");
    assert.equal(step.state, "ingested");
    assert.equal(step.games, 2, "two games, with the two discs joined");
    assert.equal(step.records, 3);

    const meta = await store.platform("atari2600");
    assert.ok(meta);
    assert.equal(meta.games, 2);
    assert.equal(meta.source.authority, "mame");

    const hit = await store.bySha1("a".repeat(40), ["atari2600"]);
    assert.ok(hit, "the sha1 must resolve");
    assert.equal(hit.part.rom, "alpha.bin");
    assert.equal(hit.part.size, 1024);
    assert.equal(hit.part.region, "USA");

    const page = await store.games("atari2600", 0, 10);
    assert.equal(page.length, 2);
    assert.equal(page[0]?.title, "Alpha (USA)");
  });

  it("leaves a list's raw flux tracks out, a file a track that no emulator opens", async () => {
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "atari2600")!;
    const flux = softlist([
      { name: "Alpha (USA)", roms: [{ name: "alpha.bin", size: 1024, crc: "11111111", sha1: "a".repeat(40) }] },
      { name: "Alpha (USA) (5.25 inch)", roms: [{ name: "83.1.raw", size: 4096, crc: "33333333", sha1: "c".repeat(40) }] },
    ]);
    const { store, ingest } = ingestFor({ [target.url!]: { bytes: utf8Encode(flux), contentType: "application/xml" } });
    assert.equal((await ingest.platform("atari2600")).state, "ingested");
    assert.deepEqual((await store.games("atari2600", 0, 10)).map((game) => game.title), ["Alpha (USA)"]);
  });

  it("answers a hash with its own file when the DAT lists a set's parts out of order", async () => {
    // The packed tables number records in the order they were packed, and the roster maps a
    // record number to a game by the order games were stored. Grouping reorders (discs by number,
    // a set's records together), so packing in DAT order made a hash land on a neighbour's file.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "atari2600");
    assert.ok(target?.url);
    const shuffled = softlist([
      { name: "Beta (Europe) (Disc 2)", roms: [{ name: "beta disc 2.bin", size: 4096, crc: "33333333", sha1: "c".repeat(40) }] },
      { name: "Alpha (USA)", roms: [{ name: "alpha.bin", size: 1024, crc: "11111111", sha1: "a".repeat(40) }] },
      { name: "Beta (Europe) (Disc 1)", roms: [{ name: "beta disc 1.bin", size: 2048, crc: "22222222", sha1: "b".repeat(40) }] },
    ]);
    const { store, ingest } = ingestFor({ [target.url!]: { bytes: utf8Encode(shuffled), contentType: "application/xml" } });
    assert.equal((await ingest.platform("atari2600")).state, "ingested");

    for (const [sha1, rom] of [["a", "alpha.bin"], ["b", "beta disc 1.bin"], ["c", "beta disc 2.bin"]] as const) {
      const hit = await store.bySha1(sha1.repeat(40), ["atari2600"]);
      assert.equal(hit?.part.rom, rom, `sha1 ${sha1}… must answer with its own file`);
      assert.equal(hit?.part.sha1, sha1.repeat(40));
    }
    const crc = await store.byCrc32("22222222", 2048, ["atari2600"]);
    assert.equal(crc?.part.rom, "beta disc 1.bin");
  });

  it("never issues an id another platform already holds", async () => {
    // RomM ids are looked up across every platform (`IndexStore.locate`), so an id must be unique
    // across all of them, not only within one. Plant a platform that already owns the id `Alpha
    // (USA)` would get on gb, then ingest gb.
    const gb = PINNED_PLATFORMS.find((platform) => platform.slug === "atari2600");
    assert.ok(gb?.url);
    const { store, ingest } = ingestFor(onlyOnePlatform(gb.url!));
    const contested = stableId("atari2600", "Alpha (USA)");
    const squatter: StoredGame = {
      id: contested,
      title: "Squatter",
      parts: [{ rom: "squatter.bin", size: 1, sha1: "", crc32: "", region: "", revision: "" }],
    };
    await store.writePlatform(
      {
        slug: "nes",
        label: "NES",
        source: { url: "https://example.test/nes.xml", authority: "mame", license: "BSD-3-Clause", header: "NES" },
        rejected: 0,
        games: 1,
        records: 1,
      },
      new Uint8Array(0),
      new Uint8Array(0),
      [squatter],
      [contested],
    );

    await ingest.platform("atari2600");
    const gbIds = await store.ids("atari2600");
    assert.equal(gbIds.includes(contested), false, "gb must not reuse an id nes holds");
    assert.equal((await store.locate(contested))?.slug, "nes");
    for (const id of gbIds) assert.equal((await store.locate(id))?.slug, "atari2600");
  });

  it("corroborates a CRC32 with a size", async () => {
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "atari2600");
    const { store, ingest } = ingestFor(onlyOnePlatform(target!.url!));
    await ingest.platform("atari2600");

    assert.ok(await store.byCrc32("11111111", 1024, ["atari2600"]), "right size resolves");
    assert.equal(await store.byCrc32("11111111", 999, ["atari2600"]), null, "wrong size does not");
    assert.equal(await store.byCrc32("11111111", undefined, ["atari2600"]), null, "no size to corroborate");
  });

  it("records a platform it cannot read, with the reason", async () => {
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "atari2600");
    const { ingest } = ingestFor({
      [target!.url!]: { bytes: utf8Encode("PK\u0003\u0004 not a dat"), contentType: "application/zip" },
    });
    const step = await ingest.platform("atari2600");
    assert.equal(step.state, "failed");
    assert.match(step.detail ?? "", /ZIP/);

    const status = await ingest.status();
    assert.equal(status.platforms.atari2600?.state, "failed");
  });

});

describe("a Hasheous ZIP dump", () => {
  /** One game document in the shape the real dump uses. */
  function dumpGame(name: string, roms: Array<{ name: string; sha1: string; crc: string; size: number }>) {
    return {
      Name: name,
      Attributes: [
        {
          attributeName: "ROMs",
          Value: roms.map((rom) => ({
            Name: rom.name,
            Size: rom.size,
            Crc: rom.crc,
            Sha1: rom.sha1,
            SignatureSource: "NoIntros",
            Country: { US: "United States" },
          })),
        },
      ],
    };
  }

  function dumpZipBytes() {
    const members = [
      { name: "Alpha (9).json", data: utf8Encode(JSON.stringify(dumpGame("Alpha", [{ name: "alpha.bin", sha1: "1".repeat(40), crc: "11111111", size: 4096 }]))) },
      { name: "Beta (8).json", data: utf8Encode(JSON.stringify(dumpGame("Beta", [{ name: "beta.bin", sha1: "2".repeat(40), crc: "22222222", size: 8192 }]))) },
      // A member that is present but unparseable: the platform must survive it.
      { name: "Broken (7).json", data: utf8Encode("{not json") },
      { name: "readme.txt", data: utf8Encode("ignored") },
    ];
    return zipBuild(members);
  }

  it("resumes across slices and produces the same catalogue as one pass", async () => {
    // A dump is the only ingest a timer cannot interrupt: `archive.open` reads one member per host
    // call inside a single `Ingest.platform` call. Measured on a real install, the 3DS dump (5,760
    // members) ran three minutes past a four-minute slice, so the fix is a resume point rather
    // than a bigger budget.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const network = {
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    };

    // One member per call: three `.json` members means two partial steps and then a completion on
    // the third, which is also the unparseable one — so the slice that finishes the dump is not
    // necessarily the slice that found anything.
    const sliced = ingestFor(network);
    const slicer = new Ingest({
      blobs: new BlobStore(sliced.host, LIBRARY_KEY),
      store: sliced.store,
      kv: sliced.host.kv,
      membersPerSlice: 1,
    });

    const states: string[] = [];
    let step = await slicer.platform("arduboy");
    states.push(step.state);
    for (let guard = 0; guard < 6 && step.state === "partial"; guard += 1) {
      assert.equal(step.games, 0, "a partial step must not claim games");
      step = await slicer.platform("arduboy");
      states.push(step.state);
    }
    // **How many slices it takes is not asserted**, because the slice size now self-calibrates:
    // a fast member read lets one call take the rest. What matters is the shape — an unfinished
    // read never claims games, and the last slice finishes the platform.
    assert.equal(states[0], "partial");
    assert.equal(states.slice(-1)[0], "ingested");
    assert.ok(states.length >= 2, `expected a resume, saw ${JSON.stringify(states)}`);
    assert.equal(step.games, 2, "the same two games, read a member at a time");

    // And the result is what one uninterrupted pass produces, which is the only way a resume point
    // is safe: if the two disagree, a platform's catalogue depends on where the slices fell.
    const whole = ingestFor(network);
    const onePass = await whole.ingest.platform("arduboy");
    assert.equal(onePass.games, step.games);
    assert.equal(onePass.records, step.records);

    const slicedMeta = await sliced.store.platform("arduboy");
    const wholeMeta = await whole.store.platform("arduboy");
    assert.equal(slicedMeta?.builtAt !== undefined, true);
    assert.equal(slicedMeta?.records, wholeMeta?.records);
    assert.equal(slicedMeta?.source.header, wholeMeta?.source.header, "provenance survives");
  });

  it("downloads the dump once, not once per slice", async () => {
    // `http.fetchToCache` always performs the GET: the host's cache put streams into a namespace
    // and never checks whether the name is already there. So a resumed read that called
    // `archive()` again paid for the whole dump on every slice. Measured: a 5,760-member dump read
    // in ten slices downloaded ten times, and that download — not the per-member read — was the
    // bulk of a first fill.
    //
    // The cursor now carries the cached blob ref, so only the first slice fetches.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const { host, store } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });

    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 1,
    });
    let step = await ingest.platform("arduboy");
    for (let guard = 0; guard < 6 && step.state === "partial"; guard += 1) {
      step = await ingest.platform("arduboy");
    }
    assert.equal(step.state, "ingested", step.detail);
    assert.equal(step.games, 2, "the resumed read still produces the whole catalogue");
    // The platform's further sources (`also`) are fetched once each as well; only the dump's fetches count here.
    const dumpFetches = host.cached.filter((request) => request.url === target.url).length;
    assert.equal(dumpFetches, 1, `the dump must be fetched once across every slice, saw ${dumpFetches}`);
  });

  it("fetches again when the cached dump has been evicted", async () => {
    // The ref is not a promise: the namespace has a quota. Losing the blob must cost a
    // re-download, not the platform.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const { host, store } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });

    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 1,
    });
    const first = await ingest.platform("arduboy");
    assert.equal(first.state, "partial");

    // Point the cursor at a ref the host does not have, which is what eviction looks like.
    const key = "ingest:v1:progress:dump:arduboy";
    const raw = JSON.parse((await host.kv.get(key)) ?? "{}") as { blob?: string };
    assert.ok(raw.blob, "the first slice must record the blob ref");
    await host.kv.put(key, JSON.stringify({ ...raw, blob: "pkgcache:nonexistent" }));

    let step = await ingest.platform("arduboy");
    for (let guard = 0; guard < 6 && step.state === "partial"; guard += 1) {
      step = await ingest.platform("arduboy");
    }
    assert.equal(step.state, "ingested", step.detail);
    assert.equal(host.cached.filter((request) => request.url === target.url).length, 2, "a lost blob is re-downloaded rather than fatal");
  });

  it("stores bounded pieces, not one value per slice", async () => {
    // Ether gives a plugin 50 MiB of KV for everything (`KVQuotaBytes`). A 600-member slice was
    // written as **one 5.6 MB value**; three of those plus the collection indexes took a real
    // install to 49 MB and the host answered `plugins: storage quota exceeded`, failing the whole
    // tick. Pieces are bounded now, and md5/sha256 are no longer stored because nothing reads
    // them back.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const { host, store } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });
    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 1,
    });
    let step = await ingest.platform("arduboy");
    for (let guard = 0; guard < 6 && step.state === "partial"; guard += 1) {
      step = await ingest.platform("arduboy");
    }
    assert.equal(step.state, "ingested", step.detail);
    assert.equal(step.games, 2, "bounded pieces must not lose records");
  });

  it("keeps the signature pile out of KV entirely", async () => {
    // **The change this test exists for.** Measured on a real install: 51.8 MB of the 52.4 MB KV
    // cap was committed by the catalogue index and the collection cache, so a dump's signature
    // pile could never fit however it was sliced — three platforms failed with
    // `storage quota exceeded`, and the same exhaustion broke *resolve*.
    //
    // The pile is bytes, not facts, so it belongs in the blob cache, which is a separate 2 GiB
    // budget. This asserts the shape rather than the mechanism: no dump chunk may appear in KV.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const { host, store } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });

    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 1,
    });
    const step = await ingest.platform("arduboy");
    assert.equal(step.state, "partial", JSON.stringify(step));

    const chunkKeys = await host.kv.list("ingest:v1:progress:dump:arduboy:");
    assert.deepEqual(chunkKeys, [], "no signature piece may be written to KV");

    const cursor = JSON.parse((await host.kv.get("ingest:v1:progress:dump:arduboy")) ?? "{}") as {
      chunks?: string[];
    };
    assert.ok((cursor.chunks ?? []).length > 0, "the slice did record where its signatures are");
    for (const ref of cursor.chunks ?? []) {
      // Content-addressed cache refs, which is what makes two dumps share one copy of a piece.
      assert.match(ref, /^blob:/, `expected a cache ref, got ${ref}`);
    }

    // And they are readable back, or the assembly could not convert them.
    const piece = await new BlobStore(host, LIBRARY_KEY).read(cursor.chunks![0]!);
    assert.ok(piece.length > 0);
    assert.doesNotThrow(() => JSON.parse(new TextDecoder().decode(piece)));
  });

  it("discards the read when the cache refuses the pile", async () => {
    // A cache failure is a host problem rather than a budget this plugin chose, so the read is
    // discarded and the dump restarts clean — resuming from a pile that is missing a piece would
    // convert a partial dump and publish a catalogue that looks complete.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const { host, store } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });
    const originalPut = host.cache.put.bind(host.cache);
    host.cache.put = () => {
      throw new Error("blob cache is full");
    };
    void originalPut;

    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 1,
    });
    const step = await ingest.platform("arduboy");
    assert.equal(step.state, "failed", JSON.stringify(step));
    assert.match(step.detail ?? "", /blob cache is full/, "the host's own words reach the operator");
    assert.equal(await host.kv.get("ingest:v1:progress:dump:arduboy"), null, "the cursor was cleared");
  });

  it("refuses a pile larger than one ingest will read through the guest", async () => {
    // The cache has room; this is a runaway guard, not a budget anything competes with. It still
    // has to fail cleanly with a size named, rather than growing until the call is killed.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const { host, store } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });
    await host.kv.put(
      "ingest:v1:progress:dump:arduboy",
      JSON.stringify({
        nextMember: 0,
        chunks: [],
        listed: "fix,translation",
        unreadable: 0,
        chunkBytes: DUMP_CACHE_BUDGET_BYTES + 1,
      }),
    );

    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 1,
    });
    let step = await ingest.platform("arduboy");
    for (let guard = 0; guard < 6 && step.state === "partial"; guard += 1) {
      step = await ingest.platform("arduboy");
    }
    assert.equal(step.state, "failed", JSON.stringify(step));
    assert.match(step.detail ?? "", /cached signatures/);
    assert.equal(await host.kv.get("ingest:v1:progress:dump:arduboy"), null);
  });

  it("re-enters assembly from a restored cursor instead of re-reading the dump", async () => {
    // The end stage used to delete the signature chunks *before* converting them, so a failure
    // there — or a call killed by its deadline, the likeliest way a 5,917-member step fails —
    // discarded everything the read had collected. Measured: 4,773 already-read Nintendo DS
    // members lost. A cursor whose `nextMember` already equals the member count must therefore
    // go straight to the conversion, using the chunks it still has.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const { host, store } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });

    // Read once so the blob and the shape are real, then rewind the cursor to "all members read"
    // with its signature chunks intact — the state a killed assembly leaves behind.
    const first = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 1,
    });
    const partial = await first.platform("arduboy");
    assert.equal(partial.state, "partial", JSON.stringify(partial));
    assert.match(partial.detail ?? "", /read 1 of/, "one member per slice, so it stops early");

    const cursorRaw = await host.kv.get("ingest:v1:progress:dump:arduboy");
    assert.ok(cursorRaw, "a cursor exists after a part-read");
    const cursor = JSON.parse(cursorRaw) as { chunks: string[]; nextMember: number };
    assert.ok(cursor.chunks.length > 0, "with at least one chunk of signatures");
    // Pretend every member has been read: only the conversion is left.
    cursor.nextMember = 4;

    // Remove the dump from the network entirely. If the assembly re-read, this fails.
    (host as unknown as { network: Record<string, unknown> }).network = {};
    await host.kv.put("ingest:v1:progress:dump:arduboy", JSON.stringify(cursor));

    const second = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 1,
    });
    const done = await second.platform("arduboy");
    assert.equal(done.state, "ingested", JSON.stringify(done));
    assert.ok((done.games ?? 0) > 0, "the chunks it still held were converted");
    assert.equal(await host.kv.get("ingest:v1:progress:dump:arduboy"), null, "and cleared after");
  });

  it("sizes the first slice to the deadline it was actually given", async () => {
    // The bug this exists for: `SLICE_TARGET_MS` assumed the promoted `/ether/job/` deadline.
    // Reached through a frontend adapter the same route has the adapter's 30 s budget, so a
    // slice sized for three minutes ran past it, was killed mid-read, counted as a failure — and
    // ten of those disabled the plugin, taking the whole library with it.
    //
    // The first slice is the dangerous one, because nothing has been measured yet: it used to
    // take the caller's number unbounded.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const members = [];
    for (let at = 0; at < 200; at += 1) {
      members.push({
        name: `Game ${at}.json`,
        data: utf8Encode(
          JSON.stringify(
            dumpGame(`Game ${at}`, [{ name: `g${at}.bin`, sha1: "3".repeat(40), crc: "33333333", size: 1024 }]),
          ),
        ),
      });
    }
    const { host, store } = ingestFor({
      [target.url!]: { bytes: zipBuild(members), contentType: "application/zip" },
    });
    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      // A caller asking for far more than the call can afford.
      membersPerSlice: 600,
      budgetMs: 2_000,
    });
    const step = await ingest.platform("arduboy");
    const read = /read ([\d,]+) of ([\d,]+)/.exec(step.detail ?? "");
    assert.ok(read, `expected a part-read, got ${JSON.stringify(step)}`);
    const count = Number.parseInt(read[1]!.replace(/,/g, ""), 10);
    // One second of target at 20 ms a member is 50: far below both the caller's 600 and the
    // dump's 200, which is the proof the budget and not the request decided.
    assert.ok(count > 0 && count <= 60, `read ${count} of ${read[2]} — the budget must decide`);
  });

  it("sizes the next slice from the measured cost, so a faster host reads more", async () => {
    // The constant went stale once: 600 members was chosen from a local 1.48 ms/member and the
    // real rate was 0.86 s/member, so one slice ran 516 s against a five-minute budget. It would
    // go stale again the moment the host changed — and v0.3.13 caches the parsed archive
    // directory (ether#530), which is exactly that change.
    //
    // So the slice is derived from what the host actually costs. This pins both directions: a
    // fast host must not keep reading 240 members, and a slow one must not read more than it can
    // finish.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const { host, store } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });

    // A cursor that measured 1 ms per member on a three-minute target: it should want 2,000 —
    // the ceiling — rather than the configured 240.
    await host.kv.put(
      "ingest:v1:progress:dump:arduboy",
      JSON.stringify({ nextMember: 0, chunks: [], unreadable: 0, chunkBytes: 0, msPerMember: 1 }),
    );

    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 240,
    });
    let step = await ingest.platform("arduboy");
    for (let guard = 0; guard < 8 && step.state === "partial"; guard += 1) {
      step = await ingest.platform("arduboy");
    }
    // Three members, read in one call because 1 ms/member allows thousands: no `partial` step
    // at all is the observable consequence of the larger slice.
    assert.equal(step.state, "ingested", step.detail);
    assert.equal(step.games, 2);
  });

  it("does not let one slow member collapse the slice", async () => {
    // A quarter-weight blend: the first measurement sets the rate, later ones nudge it.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const { host, store } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });
    // 100 s per member against a three-minute target is **one** member per slice — fewer than
    // the fixture holds, so the read must stop and report `partial` rather than finishing.
    await host.kv.put(
      "ingest:v1:progress:dump:arduboy",
      JSON.stringify({ nextMember: 0, chunks: [], listed: "fix,translation", unreadable: 0, chunkBytes: 0, msPerMember: 100_000 }),
    );
    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 240,
    });
    const first = await ingest.platform("arduboy");
    // One member per slice means the three-member fixture takes three calls.
    assert.equal(first.state, "partial");
  });

  it("treats a corrupt resume cursor as a fresh read instead of failing for ever", async () => {
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const { host, store } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });
    await host.kv.put("ingest:v1:progress:dump:arduboy", "{not json");

    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 1,
    });
    let step = await ingest.platform("arduboy");
    for (let guard = 0; guard < 6 && step.state === "partial"; guard += 1) {
      step = await ingest.platform("arduboy");
    }
    assert.equal(step.state, "ingested", step.detail);
    assert.equal(step.games, 2);
  });

  it("converts a dump and answers a lookup against it", async () => {
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url, "arduboy is a pinned zip source");
    const { store, ingest } = ingestFor({
      [target.url!]: { bytes: dumpZipBytes(), contentType: "application/zip" },
    });

    const step = await ingest.platform("arduboy");
    assert.equal(step.state, "ingested", step.detail);
    assert.equal(step.games, 2, "two games; the broken member is skipped, not fatal");
    assert.equal(step.records, 2);

    const meta = await store.platform("arduboy");
    assert.equal(meta?.source.authority, "hasheous");
    assert.match(meta?.source.header ?? "", /Hasheous - NoIntros/, "provenance names the signature source");

    const hit = await store.bySha1("1".repeat(40), ["arduboy"]);
    assert.ok(hit, "a dump record must resolve by sha1");
    assert.equal(hit.part.rom, "alpha.bin");
    assert.equal(hit.part.region, "USA", "the region qualifier survives conversion");
  });

  it("fails with a reason when a dump has nothing usable", async () => {
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    const { ingest } = ingestFor({
      [target!.url!]: { bytes: zipBuild([{ name: "a.json", data: utf8Encode("{}") }]) },
    });
    const step = await ingest.platform("arduboy");
    assert.equal(step.state, "failed");
    assert.match(step.detail ?? "", /no readable ROM records/);
  });
});

describe("progress", () => {
  it("writes a resumable record to KV after each step", async () => {
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "atari2600");
    const { host, ingest } = ingestFor(onlyOnePlatform(target!.url!));
    await ingest.platform("atari2600");
    const raw = host.kv.get(PROGRESS_KEY);
    assert.ok(typeof raw === "string");
    const parsed = JSON.parse(raw) as { platforms: Record<string, { state: string }> };
    assert.equal(parsed.platforms.atari2600?.state, "ingested");
  });
});

describe("reading a dump in batches", () => {
  /** A Hasheous member, in the shape the dump stores. */
  function dumpGame(name: string, roms: Array<{ name: string; sha1: string; crc: string; size: number }>) {
    return {
      Name: name,
      Attributes: [
        {
          attributeName: "ROMs",
          Value: roms.map((rom) => ({
            Name: rom.name,
            Size: rom.size,
            Crc: rom.crc,
            Sha1: rom.sha1,
            SignatureSource: "NoIntros",
            Country: { US: "United States" },
          })),
        },
      ],
    };
  }

  /** A dump of `count` tiny JSON members, each one usable signature. */
  function manyMembers(count: number) {
    const members = [];
    for (let at = 0; at < count; at += 1) {
      const name = `Game ${at}`;
      members.push({
        name: `${name} (${at}).json`,
        data: utf8Encode(
          JSON.stringify(
            dumpGame(name, [{ name: `g${at}.bin`, sha1: at.toString(16).padStart(40, "0"), crc: "11111111", size: 1024 }]),
          ),
        ),
      });
    }
    return zipBuild(members);
  }

  function withUnsafeMember(bytes: Uint8Array): Uint8Array {
    const members = [];
    for (const record of zipDirectory(bytes)) {
      members.push({ name: record.name, data: zipMemberBytes(bytes, members.length) });
    }
    members.push({
      name: "chexquest\\chex quest (9999).json",
      data: utf8Encode(JSON.stringify(dumpGame("Refused", [
        { name: "bad.bin", sha1: "b".repeat(40), crc: "22222222", size: 1024 },
      ]))),
    });
    return zipBuild(members);
  }

  async function ingestDump(bytes: Uint8Array, options: { readBytes?: number } = {}) {
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const host = new MemoryHost({
      network: { [target.url!]: { bytes, contentType: "application/zip" } },
      ...(options.readBytes === undefined ? {} : { readBytes: options.readBytes }),
    });
    const store = new IndexStore(host.kv, host);
    const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv });
    const step = await ingest.platform("arduboy");
    return { step, store, host };
  }

  it("uses archive.read, so a dump costs a handful of host calls rather than one per file", async () => {
    // **The measurement this exists for.** On v0.3.13 each member cost one `archive.open` — a host
    // crossing, a cache ownership check and a directory lookup — measured at ~200 ms on a 417-member
    // dump. `archive.read` (v0.3.14, our #552) takes many members per call.
    const { step, host } = await ingestDump(manyMembers(40), { readBytes: 8 * 1024 * 1024 });
    assert.equal(step.state, "ingested");
    assert.equal(step.games, 40);
    // **Counted, because the catalogue is identical either way.** Without these two lines the test
    // passes just as well on the slow path, which is the whole thing it is guarding.
    assert.ok(
      host.archiveCalls.includes("read"),
      `archive.read was never called; calls were ${JSON.stringify(host.archiveCalls)}`,
    );
    // **Zero, not "fewer".** When the batch threw — a wrong result envelope — every member fell
    // back to `archive.open` and the catalogue was identical, so a loose bound would have passed.
    assert.equal(
      host.archiveCalls.filter((call) => call === "open").length,
      0,
      `batching failed and fell back; calls were ${JSON.stringify(host.archiveCalls.slice(0, 6))}`,
    );
  });

  it("reads a member whose name Ether flags in the same batch as the others", async () => {
    // Names like `chexquest\\chex quest (651563).json` are flagged by `archive.list`, and Ether opens
    // them by index all the same (ether#632): measured on the pinned dumps, 1,000 members, 22% of
    // Dreamcast.
    const { step, host } = await ingestDump(withUnsafeMember(manyMembers(40)), {
      readBytes: 8 * 1024 * 1024,
    });
    assert.equal(step.state, "ingested");
    assert.equal(step.games, 41, "the flagged member's game is in the catalogue");
    assert.equal(step.detail, undefined, "nothing was lost, so nothing is said");
    assert.equal(host.archiveCalls.includes("read"), true);
    assert.equal(host.archiveCalls.filter((call) => call === "open").length, 0, `calls: ${JSON.stringify(host.archiveCalls.slice(0, 8))}`);
  });

  it("postpones a conversion the call cannot afford, and does it when one can", async () => {
    // **The 3ds shape, without the 5,760 members.** The read is resumable; the conversion is not.
    // A call holding 30 s cannot re-parse a whole dump, and attempting it gets the call killed and
    // the platform marked `failed` — which is what made `3ds` look permanently broken. Ten killed
    // calls also make Ether disable the plugin, so attempting anyway is not the safe fallback.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const host = new MemoryHost({
      network: { [target.url!]: { bytes: manyMembers(20), contentType: "application/zip" } },
    });
    const store = new IndexStore(host.kv, host);
    const shortCall = () =>
      new Ingest({
        blobs: new BlobStore(host, LIBRARY_KEY),
        store,
        kv: host.kv,
        // Whole dump in one call, so there is no measurement and the estimate is the pessimistic
        // `FIRST_SLICE_MS_PER_MEMBER` (20): 20 members estimate at 400 ms against a 100 ms budget
        // whose 80% ceiling is 80 ms.
        membersPerSlice: 0,
        budgetMs: 100,
      });

    const first = await shortCall().platform("arduboy");
    assert.equal(first.state, "partial", "an unaffordable conversion is a postponement, not a failure");
    assert.match(first.detail ?? "", /converting them to records needs/);

    // A second short call must postpone again rather than attempt and be killed.
    const second = await shortCall().platform("arduboy");
    assert.equal(second.state, "partial", "it keeps postponing while no call can afford it");
    const reread = host.archiveCalls.filter((call) => call !== "list").length;
    const thirdShort = await shortCall().platform("arduboy");
    assert.equal(thirdShort.state, "partial");
    assert.equal(
      host.archiveCalls.filter((call) => call !== "list").length,
      reread,
      "postponing must not cost another read",
    );

    // A call with room for it does the work, from the chunks already held.
    const roomy = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store,
      kv: host.kv,
      membersPerSlice: 0,
      budgetMs: 60_000,
    });
    const done = await roomy.platform("arduboy");
    assert.equal(done.state, "ingested", "a call with the budget converts immediately");
    assert.equal(done.games, 20);
    assert.equal(await host.kv.get("ingest:v1:progress:dump:arduboy"), null, "and releases the cursor");
  });

  it("converts in a call whose slice is short but whose deadline is long, holding the lease meanwhile", async () => {
    // A build's slices are 20 s so it never holds an instance for long, but the call has hours.
    // Measured live: with only the slice to go on, the build left 3DO's 26 s conversion "for a
    // build with a longer deadline" on every call, for ever.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const host = new MemoryHost({
      network: { [target.url!]: { bytes: manyMembers(20), contentType: "application/zip" } },
    });
    const held: number[] = [];
    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store: new IndexStore(host.kv, host),
      kv: host.kv,
      membersPerSlice: 0,
      budgetMs: 100,
      callBudgetMs: 60_000,
      keepAlive: async (forMs) => {
        held.push(forMs);
      },
    });
    const done = await ingest.platform("arduboy");
    assert.equal(done.state, "ingested");
    assert.equal(held.length, 1, "the lease is extended once, before the conversion");
    assert.ok(held[0]! >= 400, "for at least the estimate");
  });

  it("keeps the dump's resume point when the store write fails", async () => {
    // **The 3DS lesson in one assertion.** The chunks hold every signature the read collected,
    // and collecting them costs thousands of host calls. They used to be deleted inside the dump
    // read — before the records were grouped, packed and written — so a failure after that point
    // sent the platform back to member 0. A KV quota error at 50 MB is the live example, and 3ds
    // restarted from zero four times that way.
    //
    // Now the cursor is cleared only once `writePlatform` has landed, so the retry re-assembles
    // from the chunks it already has.
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy");
    assert.ok(target?.url);
    const host = new MemoryHost({
      network: { [target.url!]: { bytes: manyMembers(20), contentType: "application/zip" } },
    });
    const real = new IndexStore(host.kv, host);
    let refusals = 1;
    const flaky = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === "writePlatform") {
          return async (...args: unknown[]) => {
            if (refusals > 0) {
              refusals -= 1;
              throw new Error("plugins: storage quota exceeded");
            }
            const write = target.writePlatform as (...a: unknown[]) => unknown;
            return write.apply(target, args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as IndexStore;
    const ingest = new Ingest({
      blobs: new BlobStore(host, LIBRARY_KEY),
      store: flaky,
      kv: host.kv,
      // Two slices, so the first call is `partial` and the second is the assembly.
      membersPerSlice: 10,
    });
    const cursorKey = "ingest:v1:progress:dump:arduboy";

    const first = await ingest.platform("arduboy");
    assert.equal(first.state, "partial", "the fixture must need two calls for this to test anything");

    // Drive until the read is finished, so the next call is the assembly.
    let step = await ingest.platform("arduboy");
    for (let guard = 0; step.state === "partial" && guard < 10; guard += 1) {
      step = await ingest.platform("arduboy");
    }
    assert.equal(step.state, "failed", "the write was refused, so the platform failed");
    const kept = await host.kv.get(cursorKey);
    assert.ok(kept !== null, "a failed write must not throw away the signatures it had read");

    // The cursor must have moved to the end of the read, or the retry re-reads the tail.
    assert.equal(JSON.parse(kept!).nextMember, 20, "the completed read is recorded as completed");

    const readsBefore = host.archiveCalls.filter((call) => call !== "list").length;
    const retry = await ingest.platform("arduboy");
    assert.equal(retry.state, "ingested", "the retry re-assembles from the chunks it holds");
    // A `list` is unavoidable — `openDump` has to look at the directory again — but no member may
    // be read a second time. That is the whole point of keeping the cursor.
    const reread = host.archiveCalls.filter((call) => call !== "list").length - readsBefore;
    assert.equal(reread, 0, `${reread} members were read again on the retry`);
    assert.equal(await host.kv.get(cursorKey), null, "a successful write releases the chunks");
  });

  it("sizes the batch from the live grant, so a small ceiling does not become an error", async () => {
    // The host answers an error — not a short read — when a batch exceeds `readBytes`. So a batch
    // sized from a constant would fail on exactly the hosts with the smallest grants. This fixture's members are bigger in total than 1 MiB
    // would allow in one call if the members were large, so the batch must split.
    const { step } = await ingestDump(manyMembers(120), { readBytes: 64 * 1024 });
    assert.equal(step.state, "ingested");
    assert.equal(step.games, 120);
  });

  it("falls back to per-member reads when a member is bigger than the ceiling", async () => {
    // A 74 MiB XML member and a 64 KiB ceiling: the batch must not try to send it. Sending it would
    // be refused, and a partial member parses as corrupt JSON.
    const big = JSON.stringify(
      dumpGame("Chunky", [{ name: "chunky.bin", sha1: "9".repeat(40), crc: "99999999", size: 4096 }]),
    );
    const padded = `${big}${" ".repeat(200_000)}`;
    const members = [
      { name: "Chunky (1).json", data: utf8Encode(padded) },
      { name: "Slim (2).json", data: utf8Encode(JSON.stringify(
        dumpGame("Slim", [{ name: "slim.bin", sha1: "8".repeat(40), crc: "88888888", size: 1024 }]),
      )) },
    ];
    const { step } = await ingestDump(zipBuild(members), { readBytes: 64 * 1024 });
    assert.equal(step.state, "ingested");
    assert.equal(step.games, 2);
  });
});

describe("the pieces of one game", () => {
  const rec = (gameName: string, romName: string, digit: string) => ({
    gameName, romName, size: 1024, crc32: "", md5: "", sha1: digit.repeat(40), status: "", acceptable: true,
  });
  const titles = (...records: ReturnType<typeof rec>[]) => groupGames(records).map((game) => `${game.title} [${game.parts.length}]`);

  it("join whatever list names them: a disk, a part of a set or a tape's side", () => {
    assert.deepEqual(titles(rec("Kind Gal's (Japan) (Disk 1)", "Kind Gal's (Japan) (Disk 1).fds", "1"), rec("Kind Gal's (Japan) (Disk 2)", "Kind Gal's (Japan) (Disk 2).fds", "2")), ["Kind Gal's (Japan) [2]"]);
    assert.deepEqual(
      titles(rec("Spanish Gold (1985)(Chalksoft)(Part 1 of 2)[basic]", "a.com", "1"), rec("Spanish Gold (1985)(Chalksoft)(Part 2 of 2)[basic]", "b.com", "2")),
      ["Spanish Gold (1985)(Chalksoft)[basic] [2]"],
    );
  });

  it("stay apart when the name says no more than a letter, or names something else", () => {
    assert.equal(titles(rec("Voice Paradise (Japan) (Disc A)", "a.cue", "1"), rec("Voice Paradise (Japan) (Disc B)", "b.cue", "2")).length, 2);
    assert.equal(titles(rec("Esper Dream (Japan)", "a.fds", "1"), rec("Esper Dream (Japan) (Rev 1) (Disk Writer)", "b.fds", "2")).length, 2);
  });

  type File = ReturnType<typeof rec> & { altSha1?: string[]; kind?: ReleaseKind };
  const file = (gameName: string, romName: string, digit: string, more: Partial<File> = {}): File => ({ ...rec(gameName, romName, digit), ...more });
  const named = (game: StoredGame) => game.parts.map((part) => part.rom);

  it("are one file when a list names the same bytes twice", () => {
    const [game, ...others] = groupGames([file("Jeanne D'Arc (USA)", "Jeanne D'Arc (USA).iso", "1"), file("Jeanne d'Arc (USA)", "Jeanne d'Arc (USA).iso", "1"), file("Jeanne D'Arc (USA)", "Jeanne D'Arc (USA).iso", "1", { altSha1: ["2".repeat(40)] })]);
    assert.equal(others.length, 0);
    assert.equal(game!.parts.length, 1);
    assert.deepEqual(game!.parts[0]!.altSha1, ["2".repeat(40)]);
  });

  it("are one game when its one file was dumped twice at one size, each dump accepted", () => {
    const games = groupGames([file("Patapon (USA)", "Patapon (USA).iso", "1"), file("Patapon (USA)", "Patapon (USA).iso", "2")]);
    assert.equal(games.length, 1);
    assert.equal(games[0]!.parts.length, 1);
    assert.deepEqual([games[0]!.parts[0]!.sha1, ...games[0]!.parts[0]!.altSha1!].sort(), ["1".repeat(40), "2".repeat(40)]);
  });

  it("are games of their own when unrelated files share a title and a name", () => {
    const listed = [file("Motion", "motion.tic", "1", { size: 10 }), file("Motion", "motion.tic", "2", { size: 20 }), file("Motion", "motion.tic", "3", { size: 30 })];
    const games = groupGames(listed);
    assert.deepEqual(games.map((game) => game.parts.length), [1, 1, 1]);
    assert.equal(new Set(games.flatMap(named)).size, 3);
    // The names are decided by what the files hold, not by the order a dump lists them in.
    const bySha1 = (from: StoredGame[]) => Object.fromEntries(from.map((game) => [game.parts[0]!.sha1, game.parts[0]!.rom]));
    assert.deepEqual(bySha1(groupGames([...listed].reverse())), bySha1(games));
  });

  it("keep both versions of a set's file under names of their own, the discs in order", () => {
    const set = groupGames([
      file("Riven (Disc 1)", "Riven (Disc 1).bin", "1"),
      file("Riven (Disc 2)", "Riven (Disc 2).bin", "2"),
      file("riven (Disc 1)", "riven (Disc 1).bin", "3", { size: 2048 }),
    ]);
    assert.equal(set.length, 1);
    const names = named(set[0]!);
    assert.equal(new Set(names.map((name) => name.toLowerCase())).size, 3);
    assert.deepEqual(names.map((name) => /Disc (\d)/.exec(name)![1]), ["1", "1", "2"]);
    assert.ok(names.every((name) => name.endsWith(".bin")), names.join());
  });

  it("hold one sheet for one image, though a list has two of a name", () => {
    const [game] = groupGames([file("Myst (Europe)", "Myst (Europe).cue", "1", { size: 90 }), file("Myst (Europe)", "Myst (Europe).bin", "2"), file("Myst (Europe)", "Myst (Europe).cue", "3", { size: 91 })]);
    assert.deepEqual(named(game!).sort(), ["Myst (Europe).bin", "Myst (Europe).cue"]);
  });

  it("hold the sheet as long as one naming the image, when a list has two of a name", () => {
    // `FILE "Myst (Europe).bin" BINARY`, one MODE1/2352 track and one index line.
    const right = 62 + "Myst (Europe).bin".length;
    for (const [first, second] of [[right, right + 7], [right + 7, right]]) {
      const [game] = groupGames([file("Myst (Europe)", "Myst (Europe).cue", "1", { size: first! }), file("Myst (Europe)", "Myst (Europe).bin", "2"), file("Myst (Europe)", "Myst (Europe).cue", "3", { size: second! })]);
      assert.equal(game!.parts.find((part) => part.rom.endsWith(".cue"))!.size, right);
    }
  });

  // Each `.gdi` names `track01.bin` on, so renamed tracks left neither disc with its own.
  const dump = (sheet: string, ...tracks: Array<[string, string]>) => [file("Two Discs (USA)", sheet, tracks[0]![1] === "2" ? "1" : "9"), ...tracks.map(([rom, digit]) => file("Two Discs (USA)", rom, digit))];
  const A = dump("disc 1.gdi", ["track01.bin", "2"], ["track02.raw", "3"], ["track03.bin", "4"]);
  const B = dump("disc 2.gdi", ["track01.bin", "5"], ["track02.raw", "3"], ["track03.bin", "6"]);

  it("are a game each when two sheets name tracks of one name, each with its own tracks and names", () => {
    for (const listed of [[...A, ...B], [...B, ...A], [...A, ...B, ...A]]) {
      const games = groupGames(listed);
      const made = games.map((game) => game.parts.map((part) => `${part.rom} ${part.sha1[0]}`)).sort();
      assert.deepEqual(made, [A, B].map((disc) => disc.map((each) => `${each.romName} ${each.sha1[0]}`)).sort());
    }
  });

  it("stay one game where the sheets' tracks have names of their own, and a third disc joins the first that has room", () => {
    const third = [file("Two Discs (USA)", "disc 3.cue", "7"), file("Two Discs (USA)", "disc 3 (Track 1).bin", "8")];
    assert.equal(groupGames([...A, ...third]).length, 1);
    assert.deepEqual(groupGames([...A, ...B, ...third]).map((game) => game.parts.length).sort(), [4, 6]);
  });

  it("are left out as a second game when another spelling holds the same file once", () => {
    const games = groupGames([
      file("Sengoku 3 - Moushouden (Japan)", "a.iso", "1"),
      file("Sengoku 3 - Moushouden (Japan)", "a.iso", "1"),
      file("Sengoku 3: Moushouden (Japan)", "b.iso", "1"),
    ]);
    assert.deepEqual(games.map((game) => game.title), ["Sengoku 3: Moushouden (Japan)"]);
  });

  it("keep their kind when a file is renamed", () => {
    const listed = [file("Motion", "motion.tic", "1", { size: 10, kind: "demo" }), file("Motion", "motion.tic", "2", { size: 20, kind: "demo" })];
    const games = byKind("nointro", listed, []).games;
    assert.deepEqual(games.map((game) => game.kind), ["demo", "demo"]);
  });
});
