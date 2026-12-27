// ADR-0028: large temporaries in their own cache namespace, the catalogue kept warm ahead of the
// ROMs, and a lost index answered consistently.
//
// The live failure this pins: five multi-disc sets (332 MB to 1.18 GB) prepared through the one
// 2 GiB namespace evicted 69 of 73 index blobs, after which `/api/roms` answered `total: N,
// items: []` and `/api/roms/{id}` 404 for nearly every platform. `MemoryHost` keeps one namespace
// per library key and sweeps each least-recently-opened first, as `blobcache.Namespace` does.

import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";

import { KIND_KEY } from "../src/library.ts";
import { CatalogueUnavailable } from "../src/catalogue.ts";
import { IndexCatalogue } from "../src/index-catalogue.ts";
import {
  CATALOGUE_POINTER_PREFIXES,
  KEEP_EVERY_BYTES,
  KEEP_STATE_KEY,
  keepCatalogueWarm,
  keepIndexWarm,
  keepVerifiedGuard,
  keepVerifiedGuardWith,
  keepWarm,
} from "../src/intake/keep.ts";
import { rememberVerified } from "../src/intake/resolve.ts";
import { LIBRARY_KEY, TEMPORARY_KEY } from "../src/library.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { packRecords } from "../src/packed.ts";
import { BlobStore, resetTemporaryNamespace, setCacheWriteGuard, useTemporaryNamespace } from "../src/sources/blob.ts";
import { IndexStore, TAKEN_KEY, type StoredGame } from "../src/sources/store.ts";
import { verifyInArchive } from "../src/sources/verify.ts";
import { sha1 as sha1Of, zipBuild } from "../src/testing/digest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { platformId } from "../src/romm/payload.ts";
import { bodyOf } from "./body.ts";

afterEach(() => {
  setCacheWriteGuard(null);
  resetTemporaryNamespace();
});

function bytes(seed: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = (seed * 31 + i * 7) & 0xff;
  return out;
}

function gamesOf(slug: string, count: number, firstId: number): StoredGame[] {
  return Array.from({ length: count }, (_, g) => ({
    id: firstId + g,
    title: `${slug} Game ${g} (USA)`,
    parts: [
      {
        rom: `${slug} Game ${g} (USA).bin`,
        size: 1000 + g,
        sha1: sha1Of(bytes(firstId + g, 8)),
        crc32: (Math.imul(firstId + g + 1, 2654435761) >>> 0).toString(16).padStart(8, "0"),
        region: "USA",
        revision: "",
      },
    ],
  }));
}

async function writePlatform(store: IndexStore, slug: string, games: StoredGame[], more: { accountOnly?: number[] } = {}): Promise<void> {
  const packed = packRecords(games.flatMap((game) => game.parts.map((part) => ({ sha1: part.sha1, crc32: part.crc32, size: part.size }))));
  await store.writePlatform(
    {
      slug,
      label: slug.toUpperCase(),
      games: games.length,
      records: games.length,
      source: { url: `https://example.test/${slug}.xml`, authority: "test", license: "test", header: slug },
      rejected: 0,
      ...more,
    },
    packed.sha1,
    packed.crc32,
    games,
    games.map((game) => game.id),
  );
}

/** The bytes every index blob holds together, so a quota can be sized around them. */
async function indexBytes(store: IndexStore): Promise<number> {
  return (await store.platforms()).reduce((sum, meta) => sum + (meta.blob?.bytes ?? 0), 0);
}

const DISC = (n: number) => `https://example.test/disc-set-${n}.zip`;

describe("the temporaries namespace", () => {
  // Off in the shipped manifest (ADR-0028, amended); kept working for when Ether can do it safely.
  before(() => useTemporaryNamespace(true));
  after(() => useTemporaryNamespace(false));

  it("takes an archive fetched to check a member, while the member it proves goes to the library", async () => {
    const member = bytes(7, 300);
    const zip = zipBuild([{ name: "Game (Disc 1).bin", data: member }]);
    const host = new MemoryHost({ network: { [DISC(1)]: { bytes: zip } }, readBytes: 1 << 20 });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const verdict = await verifyInArchive(blobs, { sha1: sha1Of(member), crc32: "", size: 300 }, DISC(1), { name: "Game (Disc 1).bin" });
    assert.equal(verdict.ok, true);
    assert.equal(host.cached[0]?.libraryKey, TEMPORARY_KEY, "the archive is a temporary");
    assert.equal(host.extracted[0]?.libraryKey, LIBRARY_KEY, "the member is named into the library");
    if (verdict.ok) assert.equal(host.namespaceOf(verdict.blob!), LIBRARY_KEY, "Ether serves a blobRef from the library's namespace only");
  });

  it("keeps an archive Ether will serve as a container volume in the library, not reusing a temporary copy", async () => {
    const zip = zipBuild([{ name: "Game.gb", data: bytes(3, 64) }]);
    const host = new MemoryHost({ network: { [DISC(2)]: { bytes: zip } } });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const temporary = await blobs.archiveForChecking(DISC(2), "set.zip");
    assert.equal(host.namespaceOf(temporary.blob), TEMPORARY_KEY);
    const durable = await blobs.archiveForChecking(DISC(2), "set.zip", Date.now, { durable: true });
    assert.equal(host.cached.length, 2, "the temporary copy is not good enough for a volume");
    assert.equal(host.cached[1]?.libraryKey, LIBRARY_KEY);
    assert.equal(durable.blob, temporary.blob, "same bytes, same content-addressed ref, another namespace");
    await blobs.archiveForChecking(DISC(2), "set.zip", Date.now, { durable: true });
    assert.equal(host.cached.length, 2, "the durable copy is reused");
  });

  it("falls back to the library namespace, once, on a host that refuses the temporaries key", async () => {
    const host = new MemoryHost({
      network: { [DISC(3)]: { bytes: bytes(1, 50) }, [DISC(4)]: { bytes: bytes(2, 50) } },
      cacheKeys: [LIBRARY_KEY],
    });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const first = await blobs.text(DISC(3), "a.dat");
    const second = await blobs.text(DISC(4), "b.dat");
    assert.equal(host.namespaceOf(first.blob), LIBRARY_KEY);
    assert.equal(host.namespaceOf(second.blob), LIBRARY_KEY);
    // The refusal happens before the GET, as in `HTTPFetchToCache`, so each file was fetched once.
    assert.deepEqual(host.cached.map((request) => request.libraryKey), [LIBRARY_KEY, LIBRARY_KEY]);
  });

  it("lets five large disc sets evict only each other, never an index blob (the live failure)", async () => {
    const probe = new MemoryHost();
    const sizing = new IndexStore(probe.kv, probe);
    for (const [i, slug] of ["gb", "nes", "snes"].entries()) await writePlatform(sizing, slug, gamesOf(slug, 30, 1000 * (i + 1)));
    const quota = (await indexBytes(sizing)) + 4_000;
    // Each set is more than half the quota, so the namespace holds one at a time.
    const network: Record<string, { bytes: Uint8Array }> = {};
    for (const n of [1, 2, 3, 4, 5]) network[DISC(n)] = { bytes: bytes(n, Math.ceil(quota * 0.6)) };

    const host = new MemoryHost({ network, cacheQuotaBytes: quota });
    const store = new IndexStore(host.kv, host);
    for (const [i, slug] of ["gb", "nes", "snes"].entries()) await writePlatform(store, slug, gamesOf(slug, 30, 1000 * (i + 1)));
    const blobs = new BlobStore(host, LIBRARY_KEY);
    for (const n of [1, 2, 3, 4, 5]) await blobs.archiveForChecking(DISC(n), `disc-set-${n}.zip`).catch(() => undefined);
    for (const slug of ["gb", "nes", "snes"]) {
      assert.equal(await store.probe(slug), true, `${slug}'s index survived`);
      assert.equal(await store.lost(slug), false);
    }
    assert.equal(host.refsIn(TEMPORARY_KEY).length, 1, "the temporaries swept each other");
    assert.equal(host.cached.length, 5);
  });
});

describe("keeping the catalogue warm", () => {
  it("opens every index blob, one byte each: 73 platforms are 73 reads", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    for (let p = 0; p < 73; p += 1) await writePlatform(store, `p${p}`, gamesOf(`p${p}`, 2, 10 * p + 1));
    const read = host.cache.read!.bind(host.cache);
    const lengths: number[] = [];
    host.cache.read = (ref, range) => {
      lengths.push(range.length);
      return read(ref, range);
    };
    const report = await keepIndexWarm(host);
    assert.deepEqual(report, { platforms: 73, touched: 73, lost: 0, skipped: 0 });
    assert.equal(lengths.length, 73);
    assert.ok(lengths.every((length) => length === 1));
  });

  it("marks an index it finds gone as lost, so maintenance imports it again", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    await writePlatform(store, "gb", gamesOf("gb", 5, 100));
    await writePlatform(store, "nes", gamesOf("nes", 5, 200));
    const gbRef = (await store.platform("gb"))!.blob!.ref;
    host.evict((ref) => ref !== gbRef); // drops gb's blob, keeps the rest
    const report = await keepIndexWarm(host);
    assert.deepEqual(report, { platforms: 2, touched: 1, lost: 1, skipped: 0 });
    assert.equal(await store.lost("gb"), true);
    assert.equal(await store.lost("nes"), false);
  });

  it("opens the refs the catalogue's pointer records name, and only counts a missing one", async () => {
    const host = new MemoryHost();
    const listing = host.putBlob(bytes(1, 10));
    const bucketA = host.putBlob(bytes(2, 10));
    const bucketB = host.putBlob(bytes(3, 10));
    // The listing's key at its current version (v3 since each file keeps its page id).
    host.kv.put("minerva-list:v3:Nintendo/GB", listing);
    host.kv.put("collections:lookup:v1:gb", JSON.stringify({ builtAt: 1, refs: [bucketA, bucketB] }));
    host.kv.put("collections:v1:gb", JSON.stringify({ inline: true }));
    host.kv.put("unrelated:v1:x", host.putBlob(bytes(4, 10)));
    host.evict((ref) => ref !== bucketB); // drops bucket B only
    const report = await keepCatalogueWarm(host);
    // The listing and bucket A opened; B counted missing; the inline record and the unrelated
    // prefix name nothing to open.
    assert.deepEqual(report, { refs: 3, touched: 2, missing: 1, skipped: 0 });
    assert.ok(CATALOGUE_POINTER_PREFIXES.includes("minerva-list:v3:"));
  });

  it("refreshes the index after the ROMs, so a large write into the library evicts ROMs first", async () => {
    const probe = new MemoryHost();
    const sizing = new IndexStore(probe.kv, probe);
    await writePlatform(sizing, "gb", gamesOf("gb", 30, 1000));
    await writePlatform(sizing, "nes", gamesOf("nes", 30, 2000));
    const quota = (await indexBytes(sizing)) + 600;

    const network: Record<string, { bytes: Uint8Array }> = {};
    for (const n of [1, 2, 3]) network[DISC(n)] = { bytes: bytes(50 + n, 500) };
    const host = new MemoryHost({ network, cacheQuotaBytes: quota });
    const store = new IndexStore(host.kv, host);
    await writePlatform(store, "gb", gamesOf("gb", 30, 1000));
    await writePlatform(store, "nes", gamesOf("nes", 30, 2000));
    const roms: string[] = [];
    for (const n of [1, 2, 3]) {
      const blob = host.putBlob(bytes(n, 100));
      await rememberVerified(host.kv, String(n).repeat(40), { blob, size: 100, at: `2026-11-0${n}T00:00:00.000Z` });
      roms.push(blob);
    }
    setCacheWriteGuard(keepVerifiedGuardWith({ everyBytes: 1 }));
    // Durable writes into the library namespace: what a verified disc extract is.
    const blobs = new BlobStore(host, LIBRARY_KEY);
    for (const n of [1, 2, 3]) await blobs.fetch(DISC(n), `disc-${n}.bin`);
    for (const slug of ["gb", "nes"]) assert.equal(await store.probe(slug), true, `${slug}'s index survived`);
    assert.equal(host.blob(roms[0]!), undefined, "the oldest verification went before any index");
  });

  it("without the refresh the same writes evict the index first (why the index tier exists)", async () => {
    const probe = new MemoryHost();
    const sizing = new IndexStore(probe.kv, probe);
    await writePlatform(sizing, "gb", gamesOf("gb", 30, 1000));
    const quota = (await indexBytes(sizing)) + 600;
    const host = new MemoryHost({ network: { [DISC(1)]: { bytes: bytes(9, 500) } }, cacheQuotaBytes: quota });
    const store = new IndexStore(host.kv, host);
    await writePlatform(store, "gb", gamesOf("gb", 30, 1000));
    host.putBlob(bytes(1, 100));
    host.putBlob(bytes(2, 100));
    await new BlobStore(host, LIBRARY_KEY).fetch(DISC(1), "disc.bin");
    assert.equal(await store.probe("gb"), false);
  });

  it("gives the index its own time, so a slow ROM tier cannot starve it", async () => {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    await writePlatform(store, "gb", gamesOf("gb", 5, 100));
    const report = await keepWarm(host, { timeMs: 0, catalogueTimeMs: 0 });
    assert.equal(report.index.touched, 1);
  });
});

describe("a game's download and the keep-warm (ADR-0068)", () => {
  const MiB = 1024 * 1024;

  /** Two platforms' index, three 100-byte verified ROMs, a 500-byte download, and cache reads counted. */
  async function library(quotaOverIndex?: number) {
    const sizing = new MemoryHost();
    const sized = new IndexStore(sizing.kv, sizing);
    await writePlatform(sized, "gb", gamesOf("gb", 30, 1000));
    await writePlatform(sized, "nes", gamesOf("nes", 30, 2000));
    const host = new MemoryHost({
      network: { [DISC(1)]: { bytes: bytes(51, 500) } },
      ...(quotaOverIndex !== undefined ? { cacheQuotaBytes: (await indexBytes(sized)) + quotaOverIndex } : {}),
    });
    const store = new IndexStore(host.kv, host);
    await writePlatform(store, "gb", gamesOf("gb", 30, 1000));
    await writePlatform(store, "nes", gamesOf("nes", 30, 2000));
    const roms: string[] = [];
    for (const n of [1, 2, 3]) {
      const blob = host.putBlob(bytes(n, 100));
      await rememberVerified(host.kv, String(n).repeat(40), { blob, size: 100, at: `2026-11-0${n}T00:00:00.000Z` });
      roms.push(blob);
    }
    const reads = { count: 0 };
    const read = host.cache.read.bind(host.cache);
    host.cache.read = (ref, range) => {
      reads.count += 1;
      return read(ref, range);
    };
    const counted = (bytesSince: number) => host.kv.put(KEEP_STATE_KEY, JSON.stringify({ bytesSince, at: 0 }));
    const bytesSince = () => JSON.parse(host.kv.get(KEEP_STATE_KEY) as string).bytesSince as number;
    return { host, store, roms, reads, counted, bytesSince };
  }

  it("a download does not wait for the keep-warm past the old 64 MiB, only once a GiB has stayed", async () => {
    // Changed behaviour: with the guard the plugin installs, 900 MiB counted since the last refresh
    // used to refresh before this download (due at 64 MiB), up to 9 s the player waited for. Now the
    // download starts at once and the count carries on.
    setCacheWriteGuard(keepVerifiedGuard);
    const { reads, counted, bytesSince, host } = await library();
    await counted(900 * MiB);
    await new BlobStore(host, LIBRARY_KEY).fetch(DISC(1), "disc-1.bin");
    assert.equal(reads.count, 0, "nothing was opened before or after the download");
    assert.equal(bytesSince(), 900 * MiB + 500);
  });

  it("still refreshes before the write once a GiB has stayed since the last refresh: the burst backstop", async () => {
    setCacheWriteGuard(keepVerifiedGuard);
    const { reads, counted, bytesSince, host } = await library();
    await counted(KEEP_EVERY_BYTES);
    await new BlobStore(host, LIBRARY_KEY).fetch(DISC(1), "disc-1.bin");
    assert.ok(reads.count >= 5, `the ROMs and both index blobs were opened (${reads.count} reads)`);
    assert.equal(bytesSince(), 500, "counted afresh from the refresh");
  });

  it("between refreshes, the maintenance tick's probe keeps the index ahead of the ROMs, as the refresh did", async () => {
    // The same cache and writes as "without the refresh the same writes evict the index first",
    // with a tick between the ROMs and the download instead of a refresh before the download.
    setCacheWriteGuard(keepVerifiedGuard);
    const { store, roms, counted, host } = await library(600);
    await counted(0);
    for (const slug of ["gb", "nes"]) assert.equal(await store.probe(slug), true, "the tick: `readPlatformState` probes every platform");
    await new BlobStore(host, LIBRARY_KEY).fetch(DISC(1), "disc-1.bin");
    for (const slug of ["gb", "nes"]) assert.equal(await store.probe(slug), true, `${slug}'s index survived`);
    assert.equal(host.blob(roms[0]!), undefined, "the oldest verification went instead");
  });
});

describe("a lost index, as the RomM API answers it", () => {
  async function library() {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    await writePlatform(store, "gb", gamesOf("gb", 4, 100));
    await writePlatform(store, "nes", gamesOf("nes", 3, 200));
    const gbRef = (await store.platform("gb"))!.blob!.ref;
    /** Drop gb's index blob, as the sweep did to 69 of 73 live. */
    const loseGb = () => host.evict((ref) => ref !== gbRef);
    return { host, store, loseGb };
  }

  it("leaves a lost platform out of both total and items, so the two agree", async () => {
    const { host, store, loseGb } = await library();
    loseGb();
    await store.probe("gb");
    const catalogue = new IndexCatalogue(new IndexStore(host.kv, host));
    const page = await catalogue.page({ offset: 0, limit: 50 });
    assert.equal(page.total, 3);
    assert.equal(page.items.length, 3);
    // Asked by name it is refused, no longer answered `{items: [], total: 0}` (ADR-0073): an empty
    // page of a platform reads to Argosy as a platform with no games, and it removes their rows.
    await assert.rejects(new IndexCatalogue(new IndexStore(host.kv, host)).page({ platformSlug: "gb", offset: 0, limit: 50 }), CatalogueUnavailable);
  });

  it("notices an eviction nothing had flagged yet, during the walk, and answers without it", async () => {
    const { host, loseGb } = await library();
    loseGb();
    const page = await new IndexCatalogue(new IndexStore(host.kv, host)).page({ offset: 0, limit: 50 });
    assert.equal(page.total, page.items.length);
    assert.equal(page.total, 3);
  });

  it("refuses to state a never-published platform's ids it cannot read, rather than omitting them", async () => {
    const { host, store, loseGb } = await library();
    loseGb();
    await store.probe("gb");
    host.kv.delete(TAKEN_KEY);
    const catalogue = new IndexCatalogue(new IndexStore(host.kv, host), async () => null);
    await assert.rejects(catalogue.externalIds("gb"), CatalogueUnavailable);
    configure({ host, catalogue: new IndexCatalogue(new IndexStore(host.kv, host), async () => null) });
    const response = await dispatch({ method: "GET", path: "/api/roms/identifiers" });
    assert.equal(response.status, 503, "a client that cannot read the delete list deletes nothing");
    assert.deepEqual((bodyOf(response) as { platforms: string[] }).platforms, ["gb", "nes"], "nor any other never published");
  });

  it("answers 503 for the delete list while a published platform is lost, not ids it cannot page", async () => {
    // Before ADR-0073 the published record answered here with 200, so the list named ids `/api/roms`
    // could not return: Argosy kept them only because the two routes disagreed. The 503 keeps Argosy
    // from deleting anything, and the listing and the list now say the same thing.
    const { host, store, loseGb } = await library();
    loseGb();
    await store.probe("gb");
    host.kv.delete(TAKEN_KEY);
    const published = async (slug: string) => ({ ids: slug === "gb" ? ["game.gb.100", "game.gb.101"] : ["game.nes.200"], at: "" });
    configure({ host, catalogue: new IndexCatalogue(new IndexStore(host.kv, host), published) });
    const response = await dispatch({ method: "GET", path: "/api/roms/identifiers" });
    assert.equal(response.status, 503);
    assert.deepEqual((bodyOf(response) as { platforms: string[] }).platforms, ["gb"]);
  });

  it("answers 503 for a game it knows but cannot read, not a 404 that reads as deleted", async () => {
    const { host, store, loseGb } = await library();
    loseGb();
    await store.probe("gb");
    configure({ host, catalogue: new IndexCatalogue(new IndexStore(host.kv, host)) });
    const lost = await dispatch({ method: "GET", path: "/api/roms/101" });
    assert.equal(lost.status, 503);
    // An object, which Ether writes as JSON: a string reached clients double-encoded (measured live).
    assert.equal(typeof lost.body, "object");
    assert.equal((await dispatch({ method: "GET", path: "/api/roms/201" })).status, 200);
    assert.equal((await dispatch({ method: "GET", path: "/api/roms/999" })).status, 404);
  });
});

// ADR-0073. The state the test instance was in on 2026-12-05: the disk filled, Ether evicted the index
// blobs, and every re-import failed ("no space left on device"), while each platform's published
// record still named its games. `/api/platforms` reported the old counts, `/api/roms` listed nothing
// and `/api/roms/identifiers` named every published id.
describe("a platform whose games cannot be read, across the three routes", () => {
  const ENOSPC = "host_error: blobcache: create partial: open index-gb.txt.partial: no space left on device";

  async function instance() {
    const host = new MemoryHost();
    const store = new IndexStore(host.kv, host);
    const gb = gamesOf("gb", 4, 100);
    const nes = gamesOf("nes", 3, 200);
    await writePlatform(store, "gb", gb);
    await writePlatform(store, "nes", nes);
    const gbRef = (await store.platform("gb"))!.blob!.ref;
    const records: Record<string, string[]> = {
      gb: gb.map((game) => `game.gb.${game.id}`),
      nes: nes.map((game) => `game.nes.${game.id}`),
    };
    const published = async (slug: string) => (records[slug] === undefined ? null : { ids: records[slug]!, at: "" });
    const serve = () => configure({ host, catalogue: new IndexCatalogue(new IndexStore(host.kv, host), published) });
    const get = async (path: string, query?: Record<string, string>) => {
      const response = await dispatch({ method: "GET", path, ...(query === undefined ? {} : { query }) });
      return { status: response.status, body: bodyOf(response) };
    };
    return { host, store, gb, gbRef, serve, get };
  }

  /** Lose gb's index as it went live: evicted, noticed by maintenance's probe, then a re-import that fails. */
  async function loseAndFailReimport(state: Awaited<ReturnType<typeof instance>>): Promise<void> {
    state.host.evict((ref) => ref !== state.gbRef);
    assert.equal(await state.store.probe("gb"), false);
    state.host.writeFaults.cache.push(ENOSPC);
    await assert.rejects(writePlatform(state.store, "gb", state.gb), /no space left on device/);
    assert.equal(await state.store.lost("gb"), true, "a failed import leaves the platform lost");
  }

  it("leaves the platform out of the listing, every page and the delete list alike", async () => {
    const state = await instance();
    await loseAndFailReimport(state);
    state.serve();

    const platforms = await state.get("/api/platforms");
    assert.equal(platforms.status, 200);
    assert.deepEqual(
      (platforms.body as Array<{ slug: string; rom_count: number }>).map((entry) => [entry.slug, entry.rom_count]),
      [["nes", 3]],
      "gb is not listed, where it reported its old count",
    );
    assert.deepEqual((await state.get("/api/platforms/identifiers")).body, [platformId("nes")]);

    const all = await state.get("/api/roms", { limit: "50" });
    assert.equal(all.status, 200);
    assert.equal((all.body as { total: number }).total, 3, "every listed platform's games, and only theirs");
    const searched = await state.get("/api/roms", { search_term: "game", limit: "50" });
    assert.equal((searched.body as { total: number }).total, 3);

    // Asked about by name, the platform and its games answer 503: being rebuilt, not gone.
    const gbId = String(platformId("gb"));
    const nesId = String(platformId("nes"));
    assert.equal((await state.get(`/api/platforms/${gbId}`)).status, 503);
    assert.equal((await state.get("/api/roms", { platform_ids: gbId })).status, 503);
    assert.equal((await state.get("/api/roms", { platform_id: gbId })).status, 503);
    assert.equal((await state.get("/api/roms", { platform_ids: `${gbId},${nesId}` })).status, 503);
    assert.equal((await state.get(`/api/platforms/${nesId}`)).status, 200);
    assert.equal((await state.get("/api/roms", { platform_ids: nesId })).status, 200);

    // The delete list names no id the listing cannot return, by answering none: Argosy withholds
    // every deletion on a failed identifiers call (`RomMLibrarySyncService.kt`, `missingServerRoms`).
    const identifiers = await state.get("/api/roms/identifiers");
    assert.equal(identifiers.status, 503);
    assert.deepEqual((identifiers.body as { platforms: string[] }).platforms, ["gb"]);
  });

  it("names no list before a platform's first publish, and then without a game only an account downloads", async () => {
    const answer = async (firstId: number, published: boolean, lost: boolean) => {
      const host = new MemoryHost();
      await writePlatform(new IndexStore(host.kv, host), "gb", gamesOf("gb", 3, firstId), { accountOnly: [firstId + 1] });
      const ids = [0, 1, 2].map((at) => `game.gb.${firstId + at}`);
      if (published) {
        await host.kinds.upsert(KIND_KEY, ids.map((id) => ({ id, level: "game", playable: true, title: id, fields: {} })));
        await host.kv.put("publish:v1:gb", JSON.stringify({ ids, at: "" }));
      }
      if (lost) {
        host.evict();
        await host.kv.delete("idx:v1:taken");
      }
      configure({ host });
      return await dispatch({ method: "GET", path: "/api/roms/identifiers", headers: { "X-Ether-Viewer": "1" } });
    };
    assert.deepEqual(bodyOf(await answer(100, true, false)), [100, 102]);
    // Its index gone, the answer is no list at all: an empty one tells a client to delete everything.
    assert.equal((await answer(500, false, true)).status, 503);
    assert.equal((await answer(900, false, false)).status, 503);
  });

  it("agrees again, gb included, once the platform is imported again", async () => {
    const state = await instance();
    await loseAndFailReimport(state);
    await writePlatform(state.store, "gb", state.gb);
    assert.equal(await state.store.lost("gb"), false);
    state.serve();

    const platforms = (await state.get("/api/platforms")).body as Array<{ slug: string; rom_count: number }>;
    assert.deepEqual(platforms.map((entry) => [entry.slug, entry.rom_count]), [["gb", 4], ["nes", 3]]);
    assert.equal(((await state.get("/api/roms", { limit: "50" })).body as { total: number }).total, 7);
    const identifiers = await state.get("/api/roms/identifiers");
    assert.equal(identifiers.status, 200);
    assert.deepEqual(identifiers.body, [100, 101, 102, 103, 200, 201, 202]);
  });

  it("refuses a page of a platform found gone during the walk, and is consistent from then on", async () => {
    // Nothing had flagged the eviction, so the listing still named gb. The read that notices marks it
    // lost, and the same request answers as for a flagged platform.
    const state = await instance();
    state.host.evict((ref) => ref !== state.gbRef);
    state.serve();
    assert.equal((await state.get("/api/roms", { platform_ids: String(platformId("gb")) })).status, 503);
    assert.equal(await state.store.lost("gb"), true);
    state.serve();
    assert.deepEqual(((await state.get("/api/platforms")).body as Array<{ slug: string }>).map((entry) => entry.slug), ["nes"]);
    assert.equal((await state.get("/api/roms/identifiers")).status, 503);
  });
});
