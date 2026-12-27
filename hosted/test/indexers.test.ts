// The owner's indexers as a source (ADR-0044, ADR-0047): which releases are offered, and how.
// Usenet names and listings are shaped as Ether answered them on the test instance, 2026-11-24, with
// v0.3.22's `nzbRef`; the torrent name is a public indexer's for a GameCube game, 2026-11-27.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  allowsUncachedTorrents,
  indexerSources,
  namesPlatform,
  namesTitle,
  onlyTitle,
  regionFits,
  searchFor,
  storedMember,
  torrentFile,
} from "../src/providers/indexers.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const WII_DVD = 4_699_979_776;
const GC_DISC = 1_459_978_240;
const SHA1 = "a".repeat(40);
const WII_GAME = { title: "Wipeout 3 (USA)", platformSlug: "wii", part: { rom: "Wipeout 3 (USA).iso", sha1: SHA1, size: WII_DVD } };
const GC_GAME = { title: "Gun (USA)", platformSlug: "ngc", part: { rom: "Gun (USA).iso", sha1: SHA1, size: GC_DISC } };

type Query = { kind: string; candidate?: { nzbRef?: string; infoHash?: string }; [key: string]: unknown };

function hostWith(candidates: unknown[], listings: Record<string, unknown>, queries: Query[] = []): MemoryHost {
  const host = new MemoryHost();
  (host as unknown as { sources: unknown }).sources = {
    resolve: async (query: Query) => {
      queries.push(query);
      if (query.kind === "indexer_search") return { candidates };
      if (query.kind === "usenet_check") {
        const dead = query.candidate!.nzbRef === "dead";
        return { candidates: [{ usenetCheck: { available: !dead, checked: 32, missing: dead ? 5 : 0 } }] };
      }
      const key = query.candidate!.nzbRef ?? query.candidate!.infoHash ?? "";
      return { candidates: [listings[key] ?? {}] };
    },
  };
  return host;
}

const kinds = (queries: Query[]) => queries.map((query) => query.kind);

describe("an indexer release", () => {
  it("names the game, its platform and its region", () => {
    assert.equal(namesTitle("Wipeout.3.USA.PROPER.WII-GROUP", "Wipeout 3 (USA)"), true);
    assert.equal(namesTitle("Wipeout.the.game.USA.WII-ProCiSiON", "Wipeout 3 (USA)"), false);
    assert.equal(namesTitle("Gun_USA_NGC-GROUP", "Gun (USA)"), true);
    assert.equal(namesPlatform("Gun_USA_NGC-GROUP", "ngc"), true, "an underscore separates words");
    const prime = "Metroid Prime (USA) (Rev 2)";
    assert.equal(onlyTitle("[NGC] Metroid Prime[idnahx]", prime, "ngc"), true);
    assert.equal(onlyTitle("Metroid Prime.PAL.NGC-BRE", prime, "ngc"), true);
    assert.equal(onlyTitle("NGC Nintendo Gamecube Metroid.Prime.Europe.EnFrDeEsIt", prime, "ngc"), true);
    assert.equal(onlyTitle("[NGC] Metroid Prime 2 Echoes[idnahx]", prime, "ngc"), false, "a sequel carries the whole title");
    assert.equal(onlyTitle("Wipeout.3.USA.PROPER.WII-GROUP", "Wipeout 3 (USA)", "wii"), true);
    assert.equal(onlyTitle("The Legend Of Zelda The Wind Waker USA NGC-GROUP", "Legend of Zelda, The - The Wind Waker (USA)", "ngc"), true);
    assert.equal(namesPlatform("Top.Gun.2022.1080p.BluRay", "ngc"), false, "a film of the same name is not the game");
    assert.equal(namesPlatform("Some Game (GameCube)", "ngc"), true);
    assert.equal(namesPlatform("Aero Fighters NeoGeo CD", "neo-geo-cd"), true);
    assert.equal(regionFits("Gun_USA_NGC-GROUP", "Gun (USA)"), true);
    assert.equal(regionFits("Monster.4x4.World.Circuit.PAL.WII-SUSHi", "Monster 4x4 - World Circuit (Europe)"), true);
    assert.equal(regionFits("Monster.4x4.World.Circuit.PAL.WII-SUSHi", "Monster 4x4 - World Circuit (USA)"), false);
    assert.equal(regionFits("Some.Game.WII-GROUP", "Some Game (USA)"), true, "an untagged release is not refused for region");
  });

  it("is searched by category where the platform has one, else with its tag", () => {
    assert.deepEqual(searchFor("Wipeout 3 (USA)", "wii"), { query: "Wipeout 3", category: "1030" });
    assert.deepEqual(searchFor("Gun (USA)", "ngc"), { query: "Gun NGC", category: "1000" }, "the tag TPB's release carries; 'Gun gamecube' finds nothing there");
    assert.equal(searchFor("Doom (USA)", "dos").category, "4000");
  });

  it("is served from Usenet only as a stored member of the catalogue's exact size", () => {
    const listing = { files: [{ path: "dumptruck-wipeout3.rar", size: 50_000_000, members: [{ path: "dumptruck-wipeout3.iso", size: WII_DVD, stored: true }] }] };
    assert.deepEqual(storedMember(listing, WII_DVD), { volume: "dumptruck-wipeout3.rar", member: "dumptruck-wipeout3.iso" });
    const compressed = { files: [{ path: "x.rar", size: 1, members: [{ path: "x.iso", size: WII_DVD, stored: false }] }] };
    assert.equal(storedMember(compressed, WII_DVD), null, "Ether would hand a compressed member over as raw RAR volumes");
    const volumes = (n: number, each: number) => ({ files: Array.from({ length: n }, (_, i) => ({ path: i === 0 ? "g.rar" : `g.r${String(i - 1).padStart(2, "0")}`, size: each })) });
    assert.deepEqual(storedMember(volumes(48, 98_000_000), WII_DVD), { volume: "g.rar", member: "" }, "unlisted members: a set the disc's size can hold it stored");
    assert.equal(storedMember(volumes(20, 98_000_000), WII_DVD), null, "a set far smaller than the disc is compressed");
  });

  it("is served from a torrent only as a plain file of the catalogue's exact size", () => {
    assert.equal(torrentFile({ files: [{ path: "Gun/gun.iso", size: GC_DISC }, { path: "Gun/nfo.txt", size: 10 }] }, GC_DISC), "Gun/gun.iso");
    assert.equal(torrentFile({ files: [{ path: "Gun/gun.zip", size: GC_DISC }] }, GC_DISC), null, "an archive is other bytes");
    assert.equal(torrentFile({ files: [{ path: "Gun/gun.iso", size: 871_000_000 }] }, GC_DISC), null, "a shrunk image is not the dump");
  });
});

describe("indexerSources", () => {
  it("offers a Usenet release with its file named and the catalogue's SHA-1, and remembers it", async () => {
    const queries: Query[] = [];
    const host = hostWith(
      [
        { title: "Wipeout.3.USA.PROPER.WII-GROUP", nzbRef: "r1", nzbUrl: "ether-nzb:r1", indexer: "Usenet indexer", indexerId: "usenet-1" },
        { title: "Monster.4x4.World.Circuit.PAL.WII-SUSHi", nzbRef: "r2", nzbUrl: "ether-nzb:r2" },
      ],
      { r1: { files: [{ path: "dumptruck-wipeout3.rar", size: 1, members: [{ path: "dumptruck-wipeout3.iso", size: WII_DVD, stored: true }] }] } },
      queries,
    );
    const viewer = await indexerSources(host, WII_GAME, Date.now() + 10_000);
    assert.deepEqual([viewer.sources.length, viewer.unlisted], [0, 1], "a viewer's resolve only searches");
    queries.length = 0;
    const answer = await indexerSources(host, WII_GAME, Date.now() + 10_000, { list: true });
    assert.equal(answer.sources.length, 1);
    const source = answer.sources[0]!;
    assert.deepEqual(source.sha1s, [SHA1]);
    assert.deepEqual(source.release, {
      nzbRef: "r1",
      candidate: { nzbRef: "r1", title: "Wipeout.3.USA.PROPER.WII-GROUP", indexer: "Usenet indexer", indexerId: "usenet-1" },
      file: "dumptruck-wipeout3.rar",
      fileHint: "dumptruck-wipeout3.iso",
    }, "Ether's reference, and the candidate naming the indexer, so the NZB comes through Ether's vault");
    assert.deepEqual(kinds(queries), ["indexer_search", "usenet_check", "release_files"], "the other release does not name the game");
    await indexerSources(host, WII_GAME, Date.now() + 10_000);
    assert.equal(queries.length, 3, "the next play asks nothing: it offers what the job listed");
  });

  it("does not offer a Usenet release missing articles on the provider", async () => {
    const queries: Query[] = [];
    const host = hostWith([{ title: "Wipeout.3.USA.WII-GROUP", nzbRef: "dead", nzbUrl: "ether-nzb:dead" }], {}, queries);
    const answer = await indexerSources(host, WII_GAME, Date.now() + 10_000, { list: true });
    assert.deepEqual(answer.sources, []);
    assert.deepEqual(kinds(queries), ["indexer_search", "usenet_check"], "a dead release is not even listed");
  });

  it("offers a torrent the debrid holds, cached-only and streamed behind the digest check", async () => {
    const queries: Query[] = [];
    const host = hostWith(
      [{ title: "Gun_USA_NGC-GROUP", infoHash: "abc123", magnet: "magnet:?xt=urn:btih:abc123", seeders: 3, indexer: "Torrent indexer", indexerId: "torrent-1" }],
      { abc123: { cached: true, files: [{ index: 0, path: "Gun_USA_NGC-GROUP/gun.iso", size: GC_DISC }] } },
      queries,
    );
    const answer = await indexerSources(host, GC_GAME, Date.now() + 10_000, { list: true });
    assert.equal(answer.sources.length, 1, JSON.stringify(answer));
    const source = answer.sources[0]!;
    assert.deepEqual(source.sha1s, [SHA1]);
    assert.equal(source.size, GC_DISC);
    assert.equal(source.maxBytes, 16 * 1024 * 1024);
    assert.deepEqual(source.release, {
      infoHash: "abc123",
      magnet: "magnet:?xt=urn:btih:abc123",
      candidate: { infoHash: "abc123", magnet: "magnet:?xt=urn:btih:abc123", title: "Gun_USA_NGC-GROUP", indexer: "Torrent indexer", indexerId: "torrent-1" },
      file: "Gun_USA_NGC-GROUP/gun.iso",
      cachedOnly: true,
    });
    assert.deepEqual(kinds(queries), ["indexer_search", "release_files"], "a torrent needs no usenet_check");
    assert.equal(queries[0]!.query, "Gun NGC");
    assert.equal(queries[0]!.category, "1000", "never none: Ether reads a search without a category as a film search");
  });

  it("declares every good dump of the file, since a release of its size may hold any of them", async () => {
    const other = "b".repeat(40);
    const host = hostWith(
      [{ title: "Gun_USA_NGC-GROUP", infoHash: "abc123", magnet: "magnet:?xt=urn:btih:abc123", seeders: 3 }],
      { abc123: { cached: true, files: [{ index: 0, path: "Gun_USA_NGC-GROUP/gun.iso", size: GC_DISC }] } },
      [],
    );
    const answer = await indexerSources(host, { ...GC_GAME, part: { ...GC_GAME.part, alt: [other] } }, Date.now() + 10_000, { list: true });
    assert.deepEqual(answer.sources[0]?.sha1s, [SHA1, other]);
  });

  it("does not offer a torrent the debrid does not hold, or one without the file", async () => {
    const host = hostWith(
      [
        { title: "Gun_USA_NGC-GROUP", infoHash: "cold", seeders: 0 },
        { title: "Gun.USA.NGC-iNSOMNi", infoHash: "small", seeders: 9 },
      ],
      { cold: {}, small: { cached: true, files: [{ index: 0, path: "gun.iso", size: 871_000_000 }] } },
    );
    const answer = await indexerSources(host, GC_GAME, Date.now() + 10_000, { list: true });
    assert.deepEqual(answer.sources, []);
    assert.match(answer.reasons[0] ?? "", /2 indexer release\(s\) name this game, none holds/);
  });

  it("offers a torrent the debrid does not hold, last and fetched, only when the owner allows it (ADR-0051)", async () => {
    const release = [{ title: "Gun_USA_NGC-GROUP", infoHash: "cold", seeders: 4 }];
    const listing = { cold: { cached: false, files: [{ index: 0, path: "Gun_USA_NGC-GROUP/gun.iso", size: GC_DISC }] } };
    const refused = await indexerSources(hostWith(release, listing), GC_GAME, Date.now() + 10_000, { list: true, indexers: { skip: [], uncached: false } });
    assert.deepEqual(refused.sources, [], "cached torrents only, as the owner set");
    const host = hostWith(release, listing);
    const allowed = await indexerSources(host, GC_GAME, Date.now() + 10_000, { list: true, indexers: { skip: [], uncached: true } });
    assert.equal(allowed.sources.length, 1, JSON.stringify(allowed));
    assert.equal(allowed.sources[0]!.release!.cachedOnly, false, "Ether may have the debrid fetch it");
    assert.match(allowed.sources[0]!.label ?? "", /fetched by the debrid/);
    const later = await indexerSources(host, GC_GAME, Date.now() + 10_000, { search: false, indexers: { skip: [], uncached: false } });
    assert.deepEqual(later.sources, [], "a remembered uncached torrent is dropped once the owner allows only cached ones");
    const unseeded = await indexerSources(hostWith([{ ...release[0], seeders: 0 }], listing), GC_GAME, Date.now() + 10_000, { list: true, indexers: { skip: [], uncached: true } });
    assert.deepEqual(unseeded.sources, [], "nobody seeds it, so the debrid could never fetch it");
  });

  it("reads the owner's debrid policy, and takes anything unclear as cached-only", async () => {
    const policy = (answer: unknown) => {
      const host = new MemoryHost();
      (host as unknown as { sources: unknown }).sources = { resolve: async (query: Query) => (query.kind === "debrid" ? answer : {}) };
      return allowsUncachedTorrents(host);
    };
    assert.equal(await policy({ enabled: true, cachedOnly: false }), true);
    assert.equal(await policy({ enabled: true, cachedOnly: true }), false);
    assert.equal(await policy({ enabled: false, cachedOnly: false }), false, "no debrid to fetch it");
    assert.equal(await policy({}), false);
    assert.equal(await allowsUncachedTorrents(new MemoryHost()), false, "no sources service");
  });

  it("lists a release once for every file of a game, as a CD's tracks are resolved one by one", async () => {
    const queries: Query[] = [];
    const TRACK_1 = 400_000_000;
    const TRACK_2 = 3_528_000;
    const host = hostWith(
      [{ title: "Gun_USA_NGC-GROUP", infoHash: "abc123", seeders: 3 }],
      { abc123: { cached: true, files: [{ index: 0, path: "gun (track 1).bin", size: TRACK_1 }, { index: 1, path: "gun (track 2).bin", size: TRACK_2 }] } },
      queries,
    );
    const track = (rom: string, sha1: string, size: number) => ({ ...GC_GAME, part: { rom, sha1, size } });
    const first = await indexerSources(host, track("Gun (USA) (Track 1).bin", "1".repeat(40), TRACK_1), Date.now() + 10_000, { list: true });
    const second = await indexerSources(host, track("Gun (USA) (Track 2).bin", "2".repeat(40), TRACK_2), Date.now() + 10_000, { list: true });
    assert.equal(first.sources[0]!.release!.file, "gun (track 1).bin");
    assert.equal(second.sources[0]!.release!.file, "gun (track 2).bin");
    assert.equal(kinds(queries).filter((kind) => kind === "release_files").length, 1, "the second track reuses the first one's listing");
  });

  it("leaves out the indexers the owner picked, and searches every other one", async () => {
    const queries: Query[] = [];
    const host = hostWith([], {}, queries);
    await indexerSources(host, GC_GAME, Date.now() + 10_000, { indexers: { skip: ["slow-one"], uncached: false } });
    assert.equal(queries[0]!.onlyIndexers, undefined);
    assert.deepEqual(queries[0]!.skipIndexers, ["slow-one"]);
  });

  it("does not search when told not to, but still offers what a job found", async () => {
    const queries: Query[] = [];
    const host = hostWith(
      [{ title: "Gun_USA_NGC-GROUP", infoHash: "abc123", seeders: 3 }],
      { abc123: { cached: true, files: [{ index: 0, path: "gun.iso", size: GC_DISC }] } },
      queries,
    );
    assert.deepEqual((await indexerSources(host, GC_GAME, Date.now() + 10_000, { search: false })).sources, []);
    assert.deepEqual(queries, []);
    await indexerSources(host, GC_GAME, Date.now() + 10_000, { list: true });
    queries.length = 0;
    assert.equal((await indexerSources(host, GC_GAME, Date.now() + 10_000, { search: false })).sources.length, 1);
    assert.deepEqual(queries, []);
  });
});
