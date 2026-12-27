// The health panels on the owner's page: the failure log (`sources/health-log.ts`), the census
// maintenance counts (`intake/health-census.ts`) and the rows the page shows (`intake/health-view.ts`).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { indexSets } from "../src/testing/platform-state.ts";
import {
  HEALTH_FAILURES_KEY,
  MAX_AGE_MS,
  MAX_GROUPS,
  MAX_LOG_BYTES,
  httpFailuresIn,
  noteFailure,
  noteFailures,
  readFailures,
} from "../src/sources/health-log.ts";
import { packedKey } from "../src/providers/collections.ts";
import { advanceSetIndex } from "../src/providers/set-index-build.ts";
import { CENSUS_KEY, CENSUS_RUN_KEY, CENSUS_UNSETTLED_MS, censusDue, censusStep, gameSources, nextCensus, readCensus, recount, resetCensusCache, type PlatformCensus } from "../src/intake/health-census.ts";
import { CollectionIndexer, clearParsedBuckets } from "../src/providers/collections.ts";
import { noteRestriction } from "../src/sources/restricted.ts";
import { PSN_PLATFORM } from "../src/sources/psn.ts";
import { adviceRows, censusTotals, platformRows, problemRows, problemWords, sourceRows, statusItems } from "../src/intake/health-view.ts";
import { IndexStore, type StoredGame } from "../src/sources/store.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { packRecords } from "../src/packed.ts";
import { publishKey, publishRevKey } from "../src/intake/publish.ts";
import { gameExternalId } from "../src/intake/items.ts";
import { minervaKey } from "../src/providers/minerva.ts";
import { debridPassedBy, noteDebridOffered, noteRuntimeOpened } from "../src/sources/debrid-offers.ts";
import { noteOffered, streamGate } from "../src/sources/remote-streams.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

const T = Date.UTC(2026, 11, 18, 12);
const HOUR = 60 * 60 * 1000;

/** Ether's answers about its own sources, as `sources.resolve` gives them. */
function withDebrid(host: MemoryHost, enabled = true): MemoryHost {
  return Object.assign(host, { sources: { resolve: async (ask: { kind: string }) => (ask.kind === "debrid" ? { enabled, cachedOnly: true } : { indexers: [] }) } }) as MemoryHost;
}

describe("the failure log", () => {
  it("groups by platform, source and reason, counting and keeping the latest sample and retry", async () => {
    const host = new MemoryHost();
    await noteFailure(host.kv, { platform: "saturn", source: "archive.org", reason: "HTTP 500", sample: "SimCity 2000 (Japan)" }, T);
    await noteFailure(host.kv, { platform: "saturn", source: "archive.org", reason: "HTTP 500", sample: "Daytona USA (USA)", until: T + HOUR }, T + 60_000);
    await noteFailure(host.kv, { platform: "psx", source: "every source", reason: "no playable source" }, T + 120_000);
    const groups = await readFailures(host.kv, T + 180_000);
    assert.equal(groups.length, 2);
    assert.deepEqual(groups[0], { platform: "psx", source: "every source", reason: "no playable source", count: 1, first: T + 120_000, last: T + 120_000, until: null, sample: "" });
    assert.deepEqual(groups[1], { platform: "saturn", source: "archive.org", reason: "HTTP 500", count: 2, first: T, last: T + 60_000, until: T + HOUR, sample: "Daytona USA (USA)" });
  });

  it("keeps a group's retry when a later note says nothing of one", async () => {
    const host = new MemoryHost();
    await noteFailure(host.kv, { platform: "saturn", source: "zipped set", reason: "failed-prepare mark", until: T + 6 * HOUR }, T);
    await noteFailure(host.kv, { platform: "saturn", source: "zipped set", reason: "failed-prepare mark" }, T + HOUR);
    const [group] = await readFailures(host.kv, T + HOUR);
    assert.deepEqual([group?.count, group?.until], [2, T + 6 * HOUR]);
  });

  it("stays within its groups, its age and its bytes", async () => {
    const host = new MemoryHost();
    const many = Array.from({ length: MAX_GROUPS + 20 }, (_, at) => ({ platform: `p${at}`, source: "archive.org", reason: "HTTP 503", sample: "x".repeat(200) }));
    for (const [at, note] of many.entries()) await noteFailure(host.kv, note, T + at);
    const raw = (await host.kv.get(HEALTH_FAILURES_KEY))!;
    assert.ok(raw.length <= MAX_LOG_BYTES, `${raw.length} bytes`);
    const groups = await readFailures(host.kv, T + 1_000);
    assert.ok(groups.length <= MAX_GROUPS);
    assert.equal(groups[0]!.platform, `p${MAX_GROUPS + 19}`, "the most recently seen kept first");
    assert.ok(groups.every((group) => group.sample.length <= 80), "samples clipped");
    assert.deepEqual(await readFailures(host.kv, T + MAX_AGE_MS + 1_000), [], "and none older than two weeks");
  });

  it("never fails its caller, whatever is stored", async () => {
    const host = new MemoryHost();
    await host.kv.put(HEALTH_FAILURES_KEY, "{not json");
    await noteFailures(host.kv, [{ platform: "nes", source: "Minerva", reason: "HTTP 404" }], T);
    assert.equal((await readFailures(host.kv, T)).length, 1);
  });

  it("reads the host's fetch fault after an archive's name as archive.org's (seen live)", () => {
    const line =
      "Example Football v1.010 (1996)(Sega)(US)[!].cue: example-tosec-iso-sega-part2/Saturn/Games/[ISO]/Example Football v1.010 (1996)(Sega)(US)[!].zip: " +
      '__ETHER_FAULT__{"code":"[redacted]","message":"plugins: fetchToCache HTTP 500"} \u00b7 stopped: the set cannot be whole without x.cue';
    assert.deepEqual(httpFailuresIn(line), [{ source: "archive.org", reason: "HTTP 500" }]);
  });

  it("reads HTTP refusals from a job's progress line, keeping only the host", () => {
    const line =
      "SimCity 2000 (Japan).cue: written · SimCity 2000 (Japan) (Track 1).bin: https://archive.org/download/some-set/SimCity%202000.zip?sig=secret answered 500 · " +
      "https://minerva-archive.org/browse/x answered 404 · https://archive.org/download/other.zip answered 500 · https://archive.org/x answered 302";
    assert.deepEqual(httpFailuresIn(line), [
      { source: "archive.org", reason: "HTTP 500" },
      { source: "Minerva", reason: "HTTP 404" },
    ]);
  });
});

describe("skips noted where they are decided", () => {
  it("notes a debrid offer that failed to open, with its platform, game and retry", async () => {
    const host = new MemoryHost();
    const key = "quicker:" + "a".repeat(40);
    await noteRuntimeOpened(host, T - HOUR);
    await noteDebridOffered(host, key, T);
    assert.notEqual(await debridPassedBy(host, key, T + 60_000, { platform: "n64", sample: "Mario (USA)" }), null);
    const [group] = await readFailures(host.kv, T + 120_000);
    assert.equal(group?.platform, "n64");
    assert.equal(group?.source, "the debrid");
    assert.equal(group?.sample, "Mario (USA)");
    assert.equal(group?.until, T + 60_000 + 6 * HOUR);
  });

  it("notes an archive.org stream that failed to open", async () => {
    const host = new MemoryHost();
    const sha1 = "b".repeat(40);
    await noteOffered(host.kv, sha1, T, "https://archive.org/download/x/y.bin");
    const gate = await streamGate(host.kv, sha1, T + 60_000, { platform: "gba", sample: "Golden Sun (USA)" });
    assert.equal(gate.kind, "held");
    const [group] = await readFailures(host.kv, T + 120_000);
    assert.deepEqual([group?.platform, group?.source, group?.reason], ["gba", "archive.org stream", "stream failed to open"]);
  });
});

describe("the census", () => {
  const entry = (at: number, partial: boolean | null): PlatformCensus => ({
    at,
    listed: 1,
    playable: 1,
    login: 0,
    debrid: 0,
    locked: 0,
    signedIn: true,
    hasDebrid: true,
    by: {},
    release: "",
    catalogueAt: "",
    setIndex: partial === null ? null : { at: "", partial, archives: 1 },
    minerva: null,
    enabled: ["archive_org", "rroms", "minerva"],
    basis: "",
  });

  const all = { signedIn: true, debrid: true, enabled: ["archive_org", "rroms", "minerva"] };

  it("is due when never counted, when what it was counted from changed, or after an hour while unsettled", () => {
    assert.equal(censusDue("nes", undefined, T, all, "a"), true);
    const counted = { ...entry(T - 365 * 24 * HOUR, false), basis: "a" };
    assert.equal(censusDue("nes", counted, T, all, "a"), false, "never for its age alone");
    assert.equal(censusDue("nes", counted, T, all, "b"), true);
    const unsettled = { ...counted, unsettled: true as const };
    assert.equal(censusDue("nes", { ...unsettled, at: T - CENSUS_UNSETTLED_MS }, T, all, "a"), true);
    assert.equal(censusDue("nes", { ...unsettled, at: T - CENSUS_UNSETTLED_MS + 1 }, T, all, "a"), false);
  });

  it("is due when an Internet Archive account is saved that its games need, or one is removed", () => {
    const anonymous = { ...entry(T, false), signedIn: false };
    assert.equal(censusDue("nes", { ...anonymous, login: 3, locked: 3 }, T, all, ""), true);
    assert.equal(censusDue("nes", anonymous, T, all, ""), false, "an account adds nothing to it");
    assert.equal(censusDue("nes", { ...anonymous, login: 3, locked: 3 }, T, { ...all, signedIn: false }, ""), false);
    assert.equal(censusDue("nes", entry(T, false), T, { ...all, signedIn: false }, ""), true);
  });

  it("is due when a debrid service is added or removed, on a platform Minerva has files of", () => {
    const minerva = { ...entry(T, false), minerva: { at: "", sets: 1, files: 1, unreadable: 0 } };
    assert.equal(censusDue("nes", minerva, T, all, ""), false);
    assert.equal(censusDue("nes", minerva, T, { ...all, debrid: false }, ""), true, "removed");
    assert.equal(censusDue("nes", { ...minerva, hasDebrid: false }, T, all, ""), true, "added");
    assert.equal(censusDue("nes", { ...minerva, hasDebrid: false }, T, { ...all, debrid: false }, ""), false);
    assert.equal(censusDue("nes", entry(T, false), T, { ...all, debrid: false }, ""), false, "no Minerva file, so nothing changes");
  });

  it("counts apart the games only a signed-in member can download, until an account is saved", async () => {
    const host = new MemoryHost();
    const slug = "megadrive";
    const sha = (n: number) => n.toString(16).padStart(40, "0");
    const part = (rom: string, n: number) => ({ rom, size: 100 + n, sha1: sha(n), crc32: n.toString(16).padStart(8, "0"), region: "USA", revision: "" });
    const games = [
      { id: 1, title: "Closed (USA)", parts: [part("Closed (USA).md", 1)] },
      { id: 2, title: "Both (USA)", parts: [part("Both (USA).md", 2)] },
      { id: 3, title: "Zipped (USA)", parts: [part("Zipped (USA).md", 3)] },
      { id: 4, title: "Named Open (USA)", parts: [part("Named Open (USA).md", 4)] },
      { id: 5, title: "Nowhere (USA)", parts: [part("Nowhere (USA).md", 5)] },
    ];
    const packed = packRecords(games.flatMap((game) => game.parts).map((p) => ({ sha1: p.sha1, crc32: p.crc32, size: p.size })));
    const store = new IndexStore(host.kv, host);
    await store.writePlatform(
      { slug, label: "Mega Drive", games: games.length, records: games.length, source: { url: "https://example.test/md.dat", authority: "test", license: "test", header: "md" }, rejected: 0 },
      packed.sha1,
      packed.crc32,
      games,
      games.map((game) => game.id),
    );
    await indexSets(host, slug, [
      { identifier: "example-open", files: [{ name: "Both (USA).md", size: 102, sha1: sha(2) }, { name: "Named Open (USA).zip", size: 50 }] },
      {
        identifier: "example-closed",
        files: [
          { name: "Closed (USA).md", size: 101, sha1: sha(1) },
          { name: "Both (USA).md", size: 102, sha1: sha(2) },
          { name: "Zipped (USA).zip", size: 50 },
          { name: "Named Open (USA).md", size: 104, sha1: sha(4) },
        ],
      },
    ]);
    await noteRestriction(host.kv, "example-closed", true);
    await host.kv.put(publishKey(slug), JSON.stringify({ ids: games.map((game) => gameExternalId(slug, game.id)), games: games.length, builtAt: "", at: "" }));

    assert.equal((await censusStep(host, store, [slug], T + 60_000, () => T)).outcome, "done");
    const all = await readCensus(host.kv);
    assert.deepEqual([all[slug]!.playable, all[slug]!.login, all[slug]!.by], [2, 2, { "archive.org": 2 }]);
    const listed = platformRows(all, [slug], {}, {}, 0).rows[0]!;
    assert.deepEqual([listed.copies, listed.share, listed.needs, listed.missing], ["2", "(40%)", "2", "1"], "apart from those not found");
    const totals = censusTotals(all, [slug]);
    const advice = adviceRows({ enabled: ["archive_org"], ether: { indexers: 0, debrid: true }, account: false, refused: false, device: true }, totals);
    assert.deepEqual(advice.map((row) => row.why), ["Unlocks 2 more games. A free account is enough", "Searches for the 1 game not found yet"]);

    // An account saved, as a new runtime reads it (`credentialsOf` keeps its answer for a runtime's life).
    const signed = Object.create(host) as MemoryHost;
    host.settings.get = () => ({ archiveOrgUsername: "someone@example.test" });
    host.secrets.set("archiveOrgPassword", "example");
    assert.equal((await censusStep(signed, new IndexStore(signed.kv, signed), [slug], T + 60_000, () => T)).outcome, "done");
    const after = (await readCensus(signed.kv))[slug]!;
    assert.deepEqual([after.playable, after.login], [4, 0]);

    // Another platform counted while this one cannot be (its index lost, say) leaves its figures alone.
    const other = { ...after, at: 0 };
    await host.kv.put(CENSUS_KEY, JSON.stringify({ p: { ...(await readCensus(host.kv)), gone: other, waiting: other } }));
    await recount(host.kv, slug);
    assert.equal((await censusStep(signed, new IndexStore(signed.kv, signed), [slug], T + 60_000, () => T, [slug, "waiting"])).outcome, "done");
    assert.deepEqual(Object.keys(await readCensus(host.kv)).sort(), [slug, "waiting"].sort());
  });

  it("counts the platform it is on first, then one never counted, then the oldest", () => {
    const census = { a: entry(T - 2 * HOUR, false), b: entry(T - 3 * HOUR, false) };
    const changed = new Map([["a", "new"], ["b", "new"]]);
    assert.equal(nextCensus(["a", "b", "c"], census, "a", T, all, changed), "a");
    assert.equal(nextCensus(["a", "b", "c"], census, null, T, all, changed), "c");
    assert.equal(nextCensus(["a", "b"], census, null, T, all, changed), "b");
    assert.equal(nextCensus(["a", "b"], census, null, T, all, new Map([["a", "new"], ["b", ""]])), "a", "only the one that changed");
    assert.equal(nextCensus(["a"], census, null, T, all, new Map([["a", ""]])), null);
  });

  it("counts the published games each source holds, from local state alone", async () => {
    const host = withDebrid(new MemoryHost());
    const slug = "megadrive";
    const sha = (n: number) => n.toString(16).padStart(40, "0");
    const part = (rom: string, n: number) => ({ rom, size: 100 + n, sha1: sha(n), crc32: n.toString(16).padStart(8, "0"), region: "USA", revision: "" });
    const games = [
      { id: 1, title: "Loose (USA)", parts: [part("Loose (USA).md", 1)] }, // a loose file with its SHA-1
      { id: 2, title: "Zipped (USA)", parts: [part("Zipped (USA).md", 2)] }, // an archive in a TOSEC set
      { id: 3, title: "Minerva Only (USA)", parts: [part("Minerva Only (USA).md", 3)] }, // Minerva's DAT entry
      { id: 4, title: "Nowhere (USA)", parts: [part("Nowhere (USA).md", 4)] }, // no source
      { id: 5, title: "Hidden (USA)", parts: [part("Hidden (USA).md", 5)] }, // not published
      { id: 6, title: "Dos (USA)", parts: [part("Dos (USA).md", 6)] }, // a loose file in the Total DOS Collection
    ];
    const packed = packRecords(games.flatMap((game) => game.parts).map((p) => ({ sha1: p.sha1, crc32: p.crc32, size: p.size })));
    const store = new IndexStore(host.kv, host);
    await store.writePlatform(
      { slug, label: "Mega Drive", games: games.length, records: games.length, source: { url: "https://example.test/md.dat", authority: "test", license: "test", header: "md", prebuilt: "2026-12-17T00:00:00Z" }, rejected: 0 },
      packed.sha1,
      packed.crc32,
      games,
      games.map((game) => game.id),
    );
    await indexSets(host, slug, [
      { identifier: "no-intro-loose", files: [{ name: "Loose (USA).md", size: 101, sha1: sha(1) }] },
      { identifier: "Total_DOS_Collection_Release_16_March_2019", files: [{ name: "Games/Files/Dos (USA).md", size: 106, sha1: sha(6) }] },
      { identifier: "tosec-megadrive-2024", files: [{ name: "Zipped (USA).zip", size: 50 }] },
    ]);
    const minerva = {
      platformSlug: slug,
      sets: [{ path: "No-Intro/Sega - Mega Drive/", magnet: "magnet:?xt=urn:btih:x", infoHashes: ["x"], files: 1 }],
      files: [{ set: "No-Intro/Sega - Mega Drive/", name: "Minerva Only (USA).zip", size: 1, key: "minerva only", dat: [{ name: "Minerva Only (USA).md", size: 103, crc32: "", sha1: sha(3) }] }],
      unreadable: [{ set: "No-Intro/broken/", reason: "404" }],
      attempted: ["No-Intro/Sega - Mega Drive/"],
      builtAt: "2026-12-18T00:00:00Z",
    };
    await host.kv.put(minervaKey(slug), await new BlobStore(host, LIBRARY_KEY).put("minerva-md.json", utf8Encode(JSON.stringify(minerva))));
    await host.kv.put(publishKey(slug), JSON.stringify({ ids: [1, 2, 3, 4, 6].map((id) => gameExternalId(slug, id)), games: 4, builtAt: "", at: "" }));

    assert.deepEqual(await censusStep(host, store, [slug], T + 60_000, () => T), { outcome: "done", slug });
    const counted = (await readCensus(host.kv))[slug]!;
    assert.equal(counted.listed, 5);
    assert.equal(counted.playable, 4);
    assert.deepEqual(counted.by, { "archive.org": 1, TOSEC: 1, TDC: 1, Minerva: 1 });
    assert.match(counted.release, /^catalogue-\d+$/);
    assert.equal(counted.setIndex?.partial, false);
    assert.deepEqual(counted.minerva, { at: "2026-12-18T00:00:00Z", sets: 1, files: 1, unreadable: 1 });
    assert.equal(await host.kv.get(CENSUS_RUN_KEY), null);
    assert.deepEqual(await censusStep(host, store, [slug], T + 60_000, () => T + 30 * 24 * HOUR), { outcome: "idle" }, "and nothing is due after");
    // Published again: counted again, once.
    await host.kv.put(publishRevKey(slug), "2.5.x");
    assert.deepEqual(await censusStep(host, store, [slug], T + 60_000, () => T), { outcome: "done", slug });
    assert.deepEqual(await censusStep(host, store, [slug], T + 60_000, () => T), { outcome: "idle" });

    // The page's rows, and the page itself, from what was counted and noted.
    await noteFailure(host.kv, { platform: "saturn", source: "archive.org", reason: "HTTP 500", sample: "SimCity 2000 (Japan)", until: T + 6 * HOUR }, T);
    const all = await readCensus(host.kv);
    const [row] = platformRows(all, [slug], {}, {}, 1).rows;
    assert.deepEqual([row!.listed, row!.copies, row!.share, row!.missing], ["5", "4", "(80%)", "1"]);
    const totals = censusTotals(all, [slug]);
    assert.deepEqual([totals.copies, totals.percent, totals.by["Internet Archive"]], [4, 80, 3]);
    const [problem] = problemRows(await readFailures(host.kv, T + 2 * HOUR), T + 2 * HOUR, 1).rows;
    assert.deepEqual(
      { ...problem, id: "" },
      // The hold is on that address alone, so a retry may use another copy at once.
      { id: "", game: "SimCity 2000 (Japan)", platform: "Sega Saturn", what: "The Internet Archive answered with an error (500)", last: "2 h ago", next: "Download it again to retry" },
    );
    assert.ok((await host.kv.get(CENSUS_KEY))!.length < 2_000);

    // The debrid service removed: Minerva's game is one a debrid would add, not one ready to download.
    withDebrid(host, false);
    assert.equal((await censusStep(host, store, [slug], T + 60_000, () => T + 1)).outcome, "done");
    const without = (await readCensus(host.kv))[slug]!;
    assert.deepEqual([without.playable, without.debrid, without.login, without.by.Minerva], [3, 1, 0, undefined]);
    // And added back.
    withDebrid(host);
    assert.equal((await censusStep(host, store, [slug], T + 60_000, () => T + 2)).outcome, "done");
    assert.deepEqual([(await readCensus(host.kv))[slug]!.playable, (await readCensus(host.kv))[slug]!.debrid], [4, 0]);

    // Ether not saying is not the owner having none: nothing is counted on a guess.
    const mute = Object.assign(Object.create(host) as MemoryHost, { sources: { resolve: async () => Promise.reject(new Error("busy")) } }) as unknown as MemoryHost;
    await assert.rejects(censusStep(mute, store, [slug], T + 60_000, () => T), /busy/);
  });

  it("tells apart what an account adds, what a debrid adds, and what needs both", () => {
    const track = (n: number) => ({ rom: `Disc (Track ${n}).bin`, size: 1, sha1: n.toString(16).padStart(40, "0"), crc32: "", region: "", revision: "" });
    const game = (...n: number[]) => ({ id: 1, title: "Disc", parts: n.map(track) }) as unknown as StoredGame;
    const digits: Record<number, string> = { 1: "closed", 2: "closed", 4: "open" };
    const holdings = { digestSet: (sha1: string) => digits[parseInt(sha1, 16)] ?? null, named: () => null } as unknown as NonNullable<Parameters<typeof gameSources>[2]["holdings"]>;
    const sources = { holdings, minerva: new Set([2, 3].map((n) => n.toString(16).padStart(40, "0"))), nps: false, closed: new Set(["closed"]) };
    assert.deepEqual(gameSources("saturn", game(1), sources), ["login"]);
    assert.deepEqual(gameSources("saturn", game(3), sources), ["debrid"]);
    assert.deepEqual(gameSources("saturn", game(2), sources), ["login", "debrid"], "either is enough");
    assert.deepEqual(gameSources("saturn", game(1, 3), sources), ["both"]);
    assert.deepEqual(gameSources("saturn", game(3, 4), sources), ["debrid"]);
    assert.deepEqual(gameSources("saturn", game(2), { ...sources, debrid: true }), ["Minerva"]);
  });

  it("counts a file a pack holds loose, by its CRC-32 and size, over as many calls as it takes", async () => {
    // Measured live, 2026-12-24: the packs were never asked, so Game Boy showed 733 of its 1,704 games
    // with a copy, and 1,606 had one.
    const host = new MemoryHost();
    const slug = "videopac";
    const crc = (n: number) => (n * 0x01234567).toString(16).padStart(8, "0").slice(-8);
    const part = (rom: string, n: number) => ({ rom, size: 1_000 + n, sha1: "", crc32: crc(n), region: "", revision: "" });
    const games = [
      ...Array.from({ length: 12 }, (_, i) => ({ id: i + 1, title: `Packed ${i + 1}`, parts: [part(`packed-${i + 1}.bin`, i + 1)] })),
      { id: 13, title: "Nowhere", parts: [part("nowhere.bin", 200)] },
      { id: 14, title: "Half held", parts: [part("half-1.bin", 14), part("half-2.bin", 201)] },
      { id: 15, title: "Other size", parts: [{ ...part("size.bin", 15), size: 9 }] },
    ];
    const members = [...Array.from({ length: 15 }, (_, i) => i + 1)].map((n) => ({ name: `Renamed ${n}/file ${n}.bin`, size: 1_000 + n, crc32: crc(n) }));
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const provider = {
      sets: async () => [],
      setIds: async () => [{ identifier: "nongoodvpac-finale", publicDate: "2024-01-01", filesCount: 1 }],
      files: async () => [{ name: "NonGoodVPac.zip", size: 1_000_000 }],
      members: async () => members,
    };
    for (let call = 0; call < 5; call += 1) {
      const step = await advanceSetIndex(host, slug, { provider, blobs, label: "Videopac", deadlineAt: Number.POSITIVE_INFINITY });
      if (step.state === "complete") break;
    }
    const indexer = new CollectionIndexer(host.kv, { blobs });
    assert.equal(await indexer.hasPacked(slug), true);
    assert.deepEqual((await indexer.exactMatches(slug, blobs, { sha1: new Set(), packed: new Set([packedKey(crc(1), 1_001)]) }, 0, () => false))?.packedIn, ["nongoodvpac-finale"]);
    const packed = packRecords(games.flatMap((game) => game.parts).map((p) => ({ sha1: "0".repeat(40), crc32: p.crc32, size: p.size })));
    const store = new IndexStore(host.kv, host);
    await store.writePlatform(
      { slug, label: "Videopac", games: games.length, records: games.length, source: { url: "https://example.test/v.dat", authority: "test", license: "test", header: "v" }, rejected: 0 },
      packed.sha1,
      packed.crc32,
      games,
      games.map((game) => game.id),
    );
    await host.kv.put(publishKey(slug), JSON.stringify({ ids: games.map((game) => gameExternalId(slug, game.id)), games: games.length, builtAt: "", at: "" }));

    assert.deepEqual(await censusStep(host, store, [slug], T + 60_000, () => T), { outcome: "done", slug });
    const whole = (await readCensus(host.kv))[slug]!;
    assert.deepEqual([whole.listed, whole.playable, whole.by], [15, 12, { "archive.org": 12 }]);

    // The same with no time in any call, each in an instance that remembers nothing.
    await host.kv.delete(CENSUS_KEY);
    let calls = 0;
    for (let outcome = "more"; outcome === "more"; calls += 1) {
      assert.ok(calls < 200, "it gets to its end");
      resetCensusCache();
      ({ outcome } = await censusStep(host, store, [slug], T - 1, () => T));
    }
    assert.ok(calls > 4, `over ${calls} calls`);
    assert.deepEqual((await readCensus(host.kv))[slug], whole);

    // A source of its games just read: counted again.
    assert.equal((await censusStep(host, store, [slug], T + 60_000, () => T)).outcome, "idle");
    await recount(host.kv, slug);
    assert.equal((await censusStep(host, store, [slug], T + 60_000, () => T)).outcome, "done");
    assert.deepEqual((await readCensus(host.kv))[slug], whole, "and settled again");
  });

  it("orders the platforms by what is asked, those not yet counted at one end", () => {
    const entry = (listed: number, playable: number) => ({ listed, playable, locked: 0, by: {}, at: T, setIndex: null }) as unknown as PlatformCensus;
    const census = { nes: entry(100, 90), snes: entry(200, 20), gb: entry(10, 5) };
    const order = (ask: { sort?: string; dir?: string; q?: string }) => platformRows(census, ["nes", "snes", "gb", "psx"], {}, ask, null).rows.map((row) => row.id);
    assert.deepEqual(order({}), ["gb", "nes", "psx", "snes"]);
    assert.deepEqual(order({ sort: "copies" }), ["psx", "snes", "gb", "nes"]);
    assert.deepEqual(order({ sort: "missing", dir: "desc" }), ["snes", "nes", "gb", "psx"]);
    assert.deepEqual(order({ q: "game" }), ["gb"]);
    const cells = (one: PlatformCensus | undefined) => platformRows(one === undefined ? {} : { nes: one }, ["nes"], {}, {}, null).rows[0]!;
    assert.deepEqual([cells(undefined).listed, cells(undefined).copies], ["", "Checking"]);
    const uncounted = platformRows({}, ["nes", "gb"], { nes: 1_234, gb: 5 }, { sort: "listed", dir: "desc" }, null).rows;
    assert.deepEqual(uncounted.map((row) => [row.id, row.listed, row.copies]), [["nes", "1,234", "Checking"], ["gb", "5", "Checking"]], "what is listed is known before it is counted");
    assert.deepEqual([cells(entry(0, 0)).listed, cells(entry(0, 0)).copies, cells(entry(0, 0)).missing], ["None listed", "", ""]);
    assert.equal(cells(entry(1_000, 999)).share, "(99%)", "never 100 while one is missing");
  });

  it("is due when a source of its games is turned on or off, and not for another's", () => {
    const off = (...keys: string[]) => ({ ...all, enabled: all.enabled.filter((key) => !keys.includes(key)) });
    const minerva = { ...entry(T, false), minerva: { at: "", sets: 1, files: 1, unreadable: 0 } };
    assert.equal(censusDue("nes", minerva, T, off("archive_org"), ""), true, "its copies are not ready any more");
    assert.equal(censusDue("nes", minerva, T, off("minerva"), ""), true);
    assert.equal(censusDue("nes", minerva, T, off("rroms"), ""), true, "Minerva answers nothing without it");
    assert.equal(censusDue("nes", entry(T, false), T, off("minerva", "rroms"), ""), false, "Minerva has none of its files");
    const psn = { ...all, enabled: [...all.enabled, "nopaystation"] };
    assert.deepEqual([censusDue("nes", minerva, T, psn, ""), censusDue(PSN_PLATFORM, minerva, T, psn, "")], [false, true]);
  });

  it("does not say Minerva is on while the list that names its collections is off", () => {
    const install = { enabled: ["archive_org", "minerva"], ether: { indexers: 0, debrid: true }, account: false, refused: false, device: true };
    const row = sourceRows(install, censusTotals({}, ["nes"])).find(({ id }) => id === "minerva")!;
    assert.deepEqual([row.state, row.games], ["Needs the r-Roms megathread", ""]);
  });

  it("advises only what is not set up, and lists each source's state", () => {
    const totals = { counted: 1, waiting: 0, listed: 10, copies: 6, login: 0, debrid: 0, locked: 0, missing: 4, percent: 60, by: { "Internet Archive": 6 }, beforeDebrid: 0 };
    const bare = { enabled: ["archive_org"], ether: { indexers: 0, debrid: false }, account: false, refused: false, device: false };
    assert.deepEqual(adviceRows(bare, totals).map((row) => row.id), ["device", "account", "indexers", "debrid"]);
    assert.equal(adviceRows(bare, totals)[2]!.why, "Searches for the 4 games not found yet");
    assert.match(adviceRows(bare, { ...totals, debrid: 3 })[3]!.why!, /^Unlocks 3 more games/);
    for (const row of adviceRows(bare, totals)) assert.match(row.href!, /^\/ether\//, "a link cell is a plain link, so it needs the console's prefix");
    const full = { enabled: ["archive_org", "rroms", "minerva"], ether: { indexers: 2, debrid: true }, account: true, refused: false, device: true };
    assert.deepEqual(adviceRows(full, totals), []);
    // Ether not saying is not the owner having none.
    assert.deepEqual(adviceRows({ ...full, ether: null }, totals), []);
    const states = Object.fromEntries(sourceRows(full, totals).map((row) => [row.id, row.state]));
    assert.deepEqual(states, { archive_org: "On", minerva: "On", nopaystation: "Off", tic80: "Off", indexers: "2 set up", debrid: "On" });
    const kept = sourceRows(full, totals, new Set(["nopaystation"])).map((row) => row.id);
    assert.deepEqual(kept, ["archive_org", "minerva", "tic80", "indexers", "debrid"], "a source whose platform is left out is not shown");
    assert.deepEqual(adviceRows({ ...full, refused: true }, totals).map((row) => row.why), ["Your sign-in was refused. Check the email and password"]);
  });

  it("never says a source holds 0 games before it is counted, or that Minerva works without a debrid", () => {
    const install = { enabled: ["archive_org", "rroms", "minerva"], ether: { indexers: 0, debrid: true }, account: false, refused: false, device: false };
    const games = (of: typeof install, census: Record<string, PlatformCensus>, kept: string[]) =>
      Object.fromEntries(sourceRows(of, censusTotals(census, kept)).map((row) => [row.id, row.games]));
    assert.equal(games(install, {}, ["nes"]).archive_org, "Not checked yet");
    const half = { nes: { ...entry(T, false), by: { "archive.org": 1 } } };
    assert.deepEqual([games(install, half, ["nes", "gb"]).archive_org, games(install, half, ["nes", "gb"]).minerva], ["1 so far", "Checking"]);
    assert.deepEqual([games(install, half, ["nes"]).archive_org, games(install, half, ["nes"]).minerva], ["1", "0"]);
    // Counted before the debrid service was added.
    const before = { nes: { ...entry(T, false), hasDebrid: false, minerva: { at: "", sets: 1, files: 1, unreadable: 0 } } };
    assert.equal(games(install, before, ["nes"]).minerva, "Checking");
    const without = sourceRows({ ...install, ether: { indexers: 0, debrid: false } }, censusTotals(before, ["nes"])).find((row) => row.id === "minerva")!;
    assert.deepEqual([without.state, without.variant, without.games], ["Needs a debrid service", "warning", ""]);
  });

  it("shows how things stand, and pulses only for what needs the owner or is under way", () => {
    const install = { enabled: ["archive_org"], ether: null, account: false, refused: false, device: false };
    const levels = (...ask: Parameters<typeof statusItems>) => statusItems(...ask).map((item) => `${item.label}: ${item.level} ${item.value}`);
    assert.deepEqual(levels("new", install, [], T), ["Catalogue: off Not built yet", "Device: off Not connected", "Internet Archive: off Not signed in", "Problems: ok None this week"]);
    const failure = { platform: "", source: "x", reason: "y", count: 1, first: T, last: T, until: null, sample: "" };
    assert.deepEqual(levels("failed", { ...install, enabled: [], device: true }, [failure, { ...failure, last: T - 8 * 24 * HOUR }], T), [
      "Catalogue: error Needs attention",
      "Device: ok Connected",
      "Sources: error All turned off",
      "Problems: warn 1 this week",
    ]);
  });

  it("promises a retry only where one happens, and says when a held game can be asked for again", () => {
    const next = (source: string, reason: string, until: number | null, indexers: number | null = 1) =>
      problemRows([{ platform: "", source, reason, count: 1, first: T, last: T, until, sample: "Game" }], T, indexers).rows[0]!;
    assert.equal(next("every source", "no playable source", T + HOUR / 2).next, "Download it again after 30 min");
    assert.equal(next("every source", "no playable source", T + HOUR / 2, 0).next, "Download it again after 30 min, or add an indexer");
    assert.equal(next("every source", "no playable source", null, 0).next, "Download it again later, or add an indexer");
    assert.equal(next("zipped set", "disc incomplete", T + 5 * HOUR).next, "Download it again after 5 h");
    assert.equal(next("zipped set", "disc incomplete", T - 1).next, "Download it again to retry");
    assert.equal(next("the debrid", "offer failed to open", T + 5 * HOUR).next, "Download it again to retry");
    const list = next("Minerva index", "not built", T + HOUR);
    assert.deepEqual([list.next, list.game], ["Nothing, it retries by itself", ""]);
  });

  it("says every failure the plugin notes in words, not the log's own", () => {
    // Each `source`/`reason` pair written with `noteFailure` in `src`.
    const pairs = [["every source", "no playable source"], ["zipped set", "disc incomplete"], ["zipped set", "failed-prepare mark"], ["trusted set archive", "archive refused"], ["archive.org stream", "stream failed to open"], ["set index", "build failed"], ["set index", "building over 15 minutes"], ["Minerva index", "not built"], ["the debrid", "offer failed to open"], ["archive.org sets", "header check refused"]];
    for (const [source, reason] of pairs) assert.ok(!problemWords({ source: source!, reason: reason! }).what.includes(reason!), reason);
  });

  it("counts the carts two providers hold that no set index lists", () => {
    const game = (rom: string) => ({ id: 1, title: "Cart", parts: [{ rom, size: 1, sha1: "", crc32: "0000000a", region: "", revision: "" }] }) as unknown as StoredGame;
    const none = { holdings: null, minerva: new Set<string>(), nps: false };
    assert.deepEqual(gameSources("tic-80", game("Cart.tic"), { ...none, tic80: true }), ["TIC-80"]);
    assert.deepEqual(gameSources("pico-8", game("Cart.p8"), { ...none, pico8: true }), ["archive.org"]);
    assert.deepEqual(gameSources("tic-80", game("Cart.tic"), none), []);
  });

  it("gets on with its games when every call has no time left, on an instance that forgets", async () => {
    resetCensusCache();
    const host = new MemoryHost();
    const slug = "c64";
    const sha = (n: number) => n.toString(16).padStart(40, "0");
    const games = Array.from({ length: 70 }, (_, i) => ({
      id: i + 1,
      title: `Game ${i + 1} (USA)`,
      parts: [{ rom: `Game ${i + 1} (USA).d64`, size: 100 + i, sha1: sha(i + 1), crc32: (i + 1).toString(16).padStart(8, "0"), region: "USA", revision: "" }],
    }));
    const packed = packRecords(games.flatMap((game) => game.parts).map((p) => ({ sha1: p.sha1, crc32: p.crc32, size: p.size })));
    const store = new IndexStore(host.kv, host);
    await store.writePlatform(
      { slug, label: "C64", games: games.length, records: games.length, source: { url: "https://example.test/c64.dat", authority: "test", license: "test", header: "c64", prebuilt: "2026-12-20T00:00:00Z" }, rejected: 0 },
      packed.sha1,
      packed.crc32,
      games,
      games.map((game) => game.id),
    );
    await host.kv.put(publishKey(slug), JSON.stringify({ ids: games.map((g) => gameExternalId(slug, g.id)), games: games.length, builtAt: "", at: "" }));

    // `stopAt` is already in the past before each call, and each is on another instance.
    let calls = 0;
    let at = 0;
    for (let outcome = "more"; outcome === "more"; calls += 1) {
      assert.ok(calls < 400, `stuck at ${at}`);
      resetCensusCache();
      ({ outcome } = await censusStep(host, store, [slug], T - 1, () => T));
      const run = JSON.parse((await host.kv.get(CENSUS_RUN_KEY)) ?? "null") as { at: number; listed: number } | null;
      if (run === null) continue;
      assert.ok(run.at >= at && run.at - at <= 1, "one game at most past the deadline");
      assert.equal(run.listed, run.at);
      at = run.at;
    }
    assert.ok(calls > 70);
    assert.equal((await readCensus(host.kv))[slug]?.listed, 70);
  });

  it("reuses cached holdings across slices until setIndex.builtAt changes or the platform finishes", async () => {
    resetCensusCache();
    clearParsedBuckets();
    const host = new MemoryHost();
    const slug = "amiga";
    const sha = (n: number) => n.toString(16).padStart(40, "0");
    const games = Array.from({ length: 70 }, (_, i) => ({
      id: i + 1,
      title: `Title ${i + 1} (Europe)`,
      parts: [{ rom: `Title ${i + 1} (Europe).adf`, size: 100 + i, sha1: sha(i + 1), crc32: (i + 1).toString(16).padStart(8, "0"), region: "Europe", revision: "" }],
    }));
    const packed = packRecords(games.flatMap((game) => game.parts).map((p) => ({ sha1: p.sha1, crc32: p.crc32, size: p.size })));
    const store = new IndexStore(host.kv, host);
    await store.writePlatform(
      { slug, label: "Amiga", games: games.length, records: games.length, source: { url: "https://example.test/amiga.dat", authority: "test", license: "test", header: "amiga", prebuilt: "2026-12-20T00:00:00Z" }, rejected: 0 },
      packed.sha1,
      packed.crc32,
      games,
      games.map((game) => game.id),
    );
    await indexSets(host, slug, [{ identifier: "no-intro-amiga", files: [{ name: "Title 1 (Europe).adf", size: 100, sha1: sha(1) }] }]);
    await host.kv.put(publishKey(slug), JSON.stringify({ ids: games.map((g) => gameExternalId(slug, g.id)), games: games.length, builtAt: "", at: "" }));

    const blobs = new BlobStore(host, LIBRARY_KEY);
    let readCalls = 0;
    const origRead = host.cache.read.bind(host.cache);
    host.cache.read = async (...args) => {
      readCalls += 1;
      return origRead(...args);
    };
    const lookupKey = `collections:lookup:v1:${slug}`;
    const origLookup = JSON.parse((await host.kv.get(lookupKey))!) as { refs: string[]; digests: string[]; packed: string[]; builtAt: string };
    clearParsedBuckets();

    // The first slice reads the set index, and its time ends among the games.
    let looks = 0;
    assert.deepEqual(await censusStep(host, store, [slug], T, () => ((looks += 1) > 60 ? T : T - 1)), { outcome: "more", slug });
    const afterFirst = readCalls;
    assert.ok(afterFirst > 0);

    // Replace the lookup bucket refs with a bogus ref while keeping builtAt unchanged: cached holdings is reused.
    const origLookupRaw = (await host.kv.get(lookupKey))!;
    await host.kv.put(lookupKey, JSON.stringify({ ...origLookup, digests: ["blob:missing"], refs: ["blob:missing"] }));
    clearParsedBuckets();
    const second = await censusStep(host, store, [slug], T + 60_000, () => T);
    assert.deepEqual(second, { outcome: "done", slug });
    assert.equal((await readCensus(host.kv))[slug]?.playable, 1, "reused holdings across slices");

    // Now that the platform is done, the cache must have been cleared: re-running with a changed builtAt reloads.
    await host.kv.put(lookupKey, JSON.stringify({ ...origLookup, builtAt: "2026-12-21T00:00:00Z" }));
    await host.kv.delete(CENSUS_KEY);
    clearParsedBuckets();
    const third = await censusStep(host, store, [slug], T + 60_000, () => T);
    assert.deepEqual(third, { outcome: "done", slug });
    assert.equal((await readCensus(host.kv))[slug]?.playable, 1);

    // Restoring and checking directly with builtAt changed + broken bucket produces 0 playable (proving reload happened).
    await host.kv.put(lookupKey, JSON.stringify({ ...origLookup, digests: ["blob:missing"], refs: ["blob:missing"], builtAt: "2026-12-22T00:00:00Z" }));
    await host.kv.delete(CENSUS_KEY);
    clearParsedBuckets();
    assert.deepEqual(await censusStep(host, store, [slug], T + 60_000, () => T), { outcome: "done", slug });
    assert.equal((await readCensus(host.kv))[slug]?.playable, 0, "reloaded holdings when builtAt changed");
    // And that count does not stand: an index that could not be read is asked again after an hour.
    assert.equal((await censusStep(host, store, [slug], T + 60_000, () => T + CENSUS_UNSETTLED_MS - 1)).outcome, "idle");
    await host.kv.put(lookupKey, JSON.stringify({ ...origLookup, builtAt: "2026-12-22T00:00:00Z" }));
    clearParsedBuckets();
    assert.equal((await censusStep(host, store, [slug], T + 2 * CENSUS_UNSETTLED_MS, () => T + CENSUS_UNSETTLED_MS)).outcome, "done");
    assert.deepEqual([(await readCensus(host.kv))[slug]?.playable, (await readCensus(host.kv))[slug]?.unsettled], [1, undefined]);

    // An index still being read is written again by every slice: that alone does not have it counted again.
    const beingRead = (at: string) => host.kv.put(lookupKey, JSON.stringify({ ...origLookup, partial: true, builtAt: at }));
    const later = T + 2 * CENSUS_UNSETTLED_MS;
    await beingRead("2026-12-23T00:00:00Z");
    assert.equal((await censusStep(host, store, [slug], later + 60_000, () => later)).outcome, "done");
    await beingRead("2026-12-23T00:00:20Z");
    assert.equal((await censusStep(host, store, [slug], later + 60_000, () => later)).outcome, "idle");
    await host.kv.put(lookupKey, JSON.stringify({ ...origLookup, builtAt: "2026-12-23T00:00:40Z" }));
    clearParsedBuckets();
    assert.equal((await censusStep(host, store, [slug], later + 60_000, () => later)).outcome, "done", "whole now");

    // Silence unused-variable lint
    assert.ok(origLookupRaw.length > 0 && blobs !== null);
  });

  it("stops inside a disc game of many tracks, and counts it as one call would", async () => {
    const tracks = Array.from({ length: 40 }, (_, i) => ({ rom: `Disc (USA) (Track ${i + 1}).bin`, size: 1, sha1: (i + 1).toString(16).padStart(40, "0"), crc32: "", region: "USA", revision: "" }));
    const game = { id: 1, title: "Disc (USA)", parts: [{ ...tracks[0]!, rom: "Disc (USA).cue", sha1: "f".repeat(40) }, ...tracks] } as unknown as StoredGame;
    let asked = 0;
    const sources = { holdings: null, minerva: { has: () => (asked += 1) > 0 } as unknown as ReadonlySet<string>, nps: false, debrid: true };
    const each: Parameters<typeof gameSources>[3] = [];
    let looks = 0;
    assert.equal(gameSources("saturn", game, sources, each, () => (looks += 1) > 15), null);
    assert.equal(asked, 15);
    assert.deepEqual(gameSources("saturn", game, sources, each), ["Minerva"]);
    assert.equal(asked, 40, "each track asked about once");
    asked = 0;
    assert.deepEqual(gameSources("saturn", game, { ...sources, minerva: { has: () => (asked += 1) < 3 } as unknown as ReadonlySet<string> }), []);
    assert.equal(asked, 3, "the first track nothing holds settles it");
  });

  it("indexer.holdings reads no packed bucket", async () => {
    const host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const sha = "1".repeat(40);
    await indexSets(host, "zxs", [{ identifier: "no-intro-zxs", files: [{ name: "Game (Europe).tzx", size: 123, sha1: sha }, { name: "Named (Europe).zip", size: 45 }] }]);
    const lookupKey = "collections:lookup:v1:zxs";
    const rec = JSON.parse((await host.kv.get(lookupKey))!) as { packed: string[]; refs: string[]; digests: string[] };
    rec.packed = ["blob:should-not-be-read"];
    await host.kv.put(lookupKey, JSON.stringify(rec));

    const indexer = new CollectionIndexer(host.kv, { blobs });
    const holdings = await indexer.holdings("zxs", blobs);
    assert.ok(holdings !== null);
    assert.equal(holdings.digestSet(sha), "no-intro-zxs");
    assert.equal(holdings.named("Named (Europe)", "Named (Europe).tzx", null)?.identifier, "no-intro-zxs");
  });
});
