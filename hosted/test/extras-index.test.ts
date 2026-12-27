// Updates and DLC from index to download (ADR-0042): built from a set's torrent, kept only for a set
// the debrid holds, listed on the game, and served alone through a source-scoped ticket.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { EXTRAS_FAILED_RETRY_MS,
  EXTRAS_REFRESH_MS, EXTRAS_UNASKED_RETRY_MS, askExtras, buildExtrasStep, extrasOf, extrasStale, postponeExtras } from "../src/sources/extras-index.ts";
import { setListingUrl, setTorrentUrl } from "../src/sources/extras-sources.ts";
import { EXTRAS_SETS } from "../src/sources/extras.ts";
import { itemPayload } from "../src/romm/payload.ts";
import { content, fileContent, rom } from "../src/romm/routes.ts";
import { extraSource } from "../src/routes/kinds.ts";
import { readScope } from "../src/sources/ticket-scope.ts";
import { clearReleaseFilesMemo } from "../src/sources/release-files.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { Query } from "../src/qs.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { bodyOf } from "./body.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const HASH = "5123456789abcdef0123456789abcdef01234567";
const SET = EXTRAS_SETS["3ds"]![0]!;

function bencode(value: unknown): string {
  if (typeof value === "number") return `i${value}e`;
  if (typeof value === "string") return `${new TextEncoder().encode(value).length}:${value}`;
  if (Array.isArray(value)) return `l${value.map(bencode).join("")}e`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1));
  return `d${entries.map(([key, inner]) => bencode(key) + bencode(inner)).join("")}e`;
}

const FILES = [
  ["Shovel Knight - Treasure Trove (USA) (v4.0A, v4160) (Update).zip", 115526139],
  ["Shovel Knight - Treasure Trove - Pack 1 (USA) (DLC).zip", 11596627],
  ["Unrelated Game - Pack (USA) (DLC).zip", 1000],
] as const;

function hostWith(held: boolean, files: ReadonlyArray<readonly [string, number]> = FILES): MemoryHost {
  clearReleaseFilesMemo();
  const torrent = bencode({
    info: { files: files.map(([name, length]) => ({ length, path: ["No-Intro", SET.slice(9, -1), name] })), name: "Minerva_Myrient", "piece length": 16777216, pieces: "x".repeat(20) },
  });
  const listing = `<html><a href="javascript:void(0)" onclick="downloadMagnet('magnet:?xt=urn:btih:${HASH}&amp;dn=Minerva_Myrient')">m</a></html>`;
  const host = new MemoryHost({
    network: {
      [setTorrentUrl(SET)]: { bytes: new TextEncoder().encode(torrent) },
      [setListingUrl(SET)]: { bytes: new TextEncoder().encode(listing) },
    },
  });
  // `release_files`: the debrid's copy lists every file of the set when it holds it.
  (host as unknown as { sources: unknown }).sources = {
    resolve: async () => ({
      candidates: [held ? { infoHash: HASH, cached: true, files: files.map(([name], index) => ({ index, path: `Minerva_Myrient/${name}` })) } : { infoHash: HASH }],
    }),
  };
  return host;
}

const GAMES = async () => [{ id: 7, title: "Shovel Knight - Treasure Trove (USA)" }];

describe("a platform's extras", () => {
  it("are read from the set's torrent, matched, and kept with the set's magnet", async () => {
    const host = hostWith(true);
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES), "more", "one set a slice");
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES), "done");
    const extras = await extrasOf(host, "3ds", 7);
    assert.deepEqual(extras.map((extra) => [extra.name, extra.size, extra.kind]), [
      ["Shovel Knight - Treasure Trove (USA) (v4.0A, v4160) (Update).zip", 115526139, "update"],
      ["Shovel Knight - Treasure Trove - Pack 1 (USA) (DLC).zip", 11596627, "dlc"],
    ]);
    assert.equal(extras[0]!.set.infoHash, HASH);
  });

  it("find the set's magnet on its first file's page when the listing carries none (2026-12-13)", async () => {
    const host = hostWith(true);
    const network = (host as unknown as { network: Record<string, { bytes: Uint8Array }> }).network;
    network[setListingUrl(SET)] = { bytes: new TextEncoder().encode(`<html><div class="file-row"><a href="/rom?id=42">a</a></div></html>`) };
    const page = `<script id="rom-data" type="application/json">${JSON.stringify({ torrents: "t.torrent", magnet: `magnet:?xt=urn:btih:${HASH}&dn=Minerva_Myrient` })}</script>`;
    network[`${new URL(setListingUrl(SET)).origin}/rom?id=42`] = { bytes: new TextEncoder().encode(page) };
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES), "more");
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES), "done");
    assert.equal((await extrasOf(host, "3ds", 7))[0]?.set.infoHash, HASH);
  });

  it("wait six hours after a set that could not be read, keeping nothing half-read", async () => {
    const host = hostWith(true);
    const network = (host as unknown as { network: Record<string, { bytes: Uint8Array }> }).network;
    const listing = network[setListingUrl(SET)]!;
    delete network[setListingUrl(SET)];
    const at = 1_000_000;
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES, () => at), "skip");
    await postponeExtras(host, "3ds", "B1", at);
    assert.equal(await extrasStale(host, "3ds", "B1", at + EXTRAS_FAILED_RETRY_MS - 1), false);
    assert.equal(await extrasStale(host, "3ds", "B2", at), true, "a new catalogue does not wait");
    assert.equal(await extrasStale(host, "3ds", "B1", at + EXTRAS_FAILED_RETRY_MS), true);
    network[setListingUrl(SET)] = listing;
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES), "more");
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES), "done");
  });

  it("stand when the set's torrent is answered by a page, cut short or empty, and the set is tried again (six hours on)", async () => {
    const host = hostWith(true);
    const network = (host as unknown as { network: Record<string, { bytes: Uint8Array }> }).network;
    const whole = network[setTorrentUrl(SET)]!;
    let clock = 1_000_000;
    const run = async () => {
      let step = await buildExtrasStep(host, "3ds", "B1", GAMES, () => clock);
      while (step === "more") step = await buildExtrasStep(host, "3ds", "B1", GAMES, () => clock);
      return step;
    };
    assert.equal(await run(), "done");
    const listed = await extrasOf(host, "3ds", 7);
    assert.equal(listed.length, 2);
    for (const bytes of [
      new TextEncoder().encode("<html>Just a moment...</html>"),
      whole.bytes.subarray(0, 300),
      whole.bytes.subarray(0, whole.bytes.length - 10),
      new TextEncoder().encode(bencode({ info: { length: 5, name: "one.zip", "piece length": 16777216, pieces: "x".repeat(20) } })),
    ]) {
      clock += EXTRAS_REFRESH_MS;
      network[setTorrentUrl(SET)] = { bytes };
      assert.equal(await run(), "skip");
      assert.deepEqual(await extrasOf(host, "3ds", 7), listed, "the list held stands");
      await postponeExtras(host, "3ds", "B1", clock);
      assert.equal(await extrasStale(host, "3ds", "B1", clock + EXTRAS_FAILED_RETRY_MS), true);
    }
    network[setTorrentUrl(SET)] = whole;
    assert.equal(await run(), "done");
    assert.deepEqual(await extrasOf(host, "3ds", 7), listed);
  });

  it("are asked of the debrid again an hour on when none could be asked, without reading the set again", async () => {
    // Seen on a fresh install (2026-12-13): extras ran before TorBox was added and stayed empty.
    const host = hostWith(true);
    const sources = (host as unknown as { sources: unknown }).sources;
    (host as unknown as { sources: unknown }).sources = { resolve: async () => { throw new Error("plugins: host service unavailable"); } };
    let clock = 1_000_000;
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES, () => clock), "more");
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES, () => clock), "done");
    assert.deepEqual(await extrasOf(host, "3ds", 7), []);
    assert.equal(await extrasStale(host, "3ds", "B1", clock + EXTRAS_UNASKED_RETRY_MS - 1), false);
    assert.equal(await extrasStale(host, "3ds", "B1", clock + EXTRAS_UNASKED_RETRY_MS), true);
    (host as unknown as { sources: unknown }).sources = sources;
    clearReleaseFilesMemo();
    clock += EXTRAS_UNASKED_RETRY_MS;
    const before = host.cached.length;
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES, () => clock), "done", "straight to the debrid's question");
    assert.equal(host.cached.length, before, "the set is not fetched again");
    assert.equal((await extrasOf(host, "3ds", 7)).length, 2);
    assert.equal(await extrasStale(host, "3ds", "B1", clock + EXTRAS_UNASKED_RETRY_MS), false);
  });

  it("are asked of the debrid by an owner's Build when maintenance got no answer, and matched at once", async () => {
    const host = hostWith(true);
    const service = host as unknown as { sources: unknown };
    const foreground = service.sources;
    const background = { resolve: async () => { throw new Error("plugins: host service unavailable"); } };
    service.sources = background;
    const clock = 1_800_000_000_000;
    await buildExtrasStep(host, "3ds", "B1", GAMES, () => clock);
    await buildExtrasStep(host, "3ds", "B1", GAMES, () => clock);
    assert.deepEqual(await askExtras(host, clock), { answered: [], unanswered: ["3ds"] });
    assert.equal(await extrasStale(host, "3ds", "B1", clock), false);
    service.sources = foreground;
    assert.deepEqual(await askExtras(host, clock), { answered: ["3ds"], unanswered: [] });
    assert.equal(await extrasStale(host, "3ds", "B1", clock), true, "due at the next slice");
    service.sources = background;
    assert.equal(await buildExtrasStep(host, "3ds", "B1", GAMES, () => clock), "done", "from the answer kept");
    assert.equal((await extrasOf(host, "3ds", 7)).length, 2);
    assert.deepEqual(await askExtras(host, clock), { answered: [], unanswered: [] }, "nothing left to ask");
    // A new catalogue asks again in the background, with no answer: the owner's still stands for a week.
    for (const key of await host.kv.list("release-files:")) await host.kv.delete(key);
    clearReleaseFilesMemo();
    await buildExtrasStep(host, "3ds", "B2", GAMES, () => clock);
    await buildExtrasStep(host, "3ds", "B2", GAMES, () => clock);
    assert.equal((await extrasOf(host, "3ds", 7)).length, 2);
    assert.equal(await extrasStale(host, "3ds", "B2", clock + EXTRAS_UNASKED_RETRY_MS), false);
    assert.equal(await extrasStale(host, "3ds", "B2", clock + 8 * 24 * 60 * 60_000), true, "then the background tries again");
  });

  it("are asked by a Build's first call, and by no later one", async () => {
    const host = hostWith(true);
    const service = host as unknown as { sources: unknown };
    const foreground = service.sources;
    service.sources = { resolve: async () => { throw new Error("plugins: host service unavailable"); } };
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    service.sources = foreground;
    configure({ host });
    await dispatch({ method: "POST", path: "/ether/job/build-catalogue", body: { continuation: { done: [], run: 1 } } });
    assert.equal(await extrasStale(host, "3ds", "B1"), false, "still waiting");
    await dispatch({ method: "POST", path: "/ether/job/build-catalogue", body: {} });
    assert.equal(await extrasStale(host, "3ds", "B1"), true, "answered, and due to be matched");
  });

  it("keep what the debrid listed last time when it cannot be asked", async () => {
    const host = hostWith(true);
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    assert.equal((await extrasOf(host, "3ds", 7)).length, 2);
    clearReleaseFilesMemo();
    for (const key of await host.kv.list("release-files:")) await host.kv.delete(key);
    (host as unknown as { sources: unknown }).sources = { resolve: async () => { throw new Error("plugins: host service unavailable"); } };
    await buildExtrasStep(host, "3ds", "B2", GAMES);
    assert.equal(await buildExtrasStep(host, "3ds", "B2", GAMES), "done");
    assert.equal((await extrasOf(host, "3ds", 7)).length, 2);
  });

  it("are matched in pieces that stop with the slice, and come out the same", async () => {
    const many = Array.from({ length: 180 }, (_, at) => [`Other ${at} (USA) (DLC).zip`, 10] as const);
    const host = hostWith(true, [...many, ...FILES]);
    let clock = 0;
    let read = 0;
    const games = async () => {
      read += 1;
      return await GAMES();
    };
    // Every look at the clock is a millisecond on, and the slice is over from the start.
    const step = async () => await buildExtrasStep(host, "3ds", "B1", games, () => (clock += 1), 0);
    const outcomes = [await step()];
    while (outcomes[outcomes.length - 1] === "more" && outcomes.length < 20) outcomes.push(await step());
    assert.equal(outcomes[outcomes.length - 1], "done");
    assert.ok(outcomes.length >= 7, `the set fetched, parsed, the debrid asked, then four pieces: ${outcomes.length}`);
    assert.equal(read, 1, "the games are read once");
    assert.deepEqual((await extrasOf(host, "3ds", 7)).map((extra) => extra.kind), ["update", "dlc"]);
  });

  it("are all kept for a set TorBox holds only as its zip, which Ether opens a file inside", async () => {
    const many = Array.from({ length: 120 }, (_, at) => [`Other ${at} (USA) (DLC).zip`, 10] as const);
    const host = hostWith(false, [...FILES, ...many]);
    const asked: string[] = [];
    (host as unknown as { sources: unknown }).sources = {
      resolve: async (query: { kind: string; fileCount?: number }) => {
        asked.push(`${query.kind}:${query.fileCount}`);
        return { candidates: [{ infoHash: HASH, cached: true, files: [{ index: 0, path: "Minerva_Myrient.zip" }] }] };
      },
    };
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    assert.equal((await extrasOf(host, "3ds", 7)).length, 2);
    assert.deepEqual(asked, ["release_files:123"], "the set's file count lets Ether look past TorBox's cache check");
  });

  it("are kept only when the debrid's copy lists them: a cached set can be one file someone fetched", async () => {
    const host = hostWith(true);
    (host as unknown as { sources: unknown }).sources = {
      // As TorBox answered for PS3's updates set, live: a placeholder and the one file fetched.
      resolve: async () => ({ candidates: [{ infoHash: HASH, cached: true, files: [{ index: 0, path: `.${HASH}.parts` }, { index: 1, path: `Minerva_Myrient/${FILES[1][0]}` }] }] }),
    };
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    assert.deepEqual((await extrasOf(host, "3ds", 7)).map((extra) => extra.kind), ["dlc"]);
  });

  it("are left out when the debrid does not hold the set, so nothing listed fails to download", async () => {
    const host = hostWith(false);
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    const games = async () => assert.fail("no file is held, so no game is read");
    assert.equal(await buildExtrasStep(host, "3ds", "B1", games), "done");
    assert.deepEqual(await extrasOf(host, "3ds", 7), []);
  });
});

describe("an extra of a game", () => {
  const game = { id: 7, platformSlug: "3ds", title: "Shovel Knight - Treasure Trove (USA)", fsName: "Shovel Knight (USA).3ds", region: "USA", revision: "", parts: [{ romName: "Shovel Knight (USA).3ds", size: 100, crc32: "", md5: "", sha1: "a".repeat(40) }] };

  it("is listed as a file in its category, after the game's own", () => {
    const payload = itemPayload(game, { extras: [{ name: "Pack 1 (USA) (DLC).zip", size: 11, kind: "dlc" }] }) as { files: Array<Record<string, unknown>>; fs_size_bytes: number; has_multiple_files: boolean };
    assert.equal(payload.files.length, 2);
    assert.deepEqual(
      { category: payload.files[1]!.category, path: payload.files[1]!.file_path, name: payload.files[1]!.file_name },
      { category: "dlc", path: "roms/3ds/Shovel Knight (USA)/dlc", name: "Pack 1 (USA) (DLC).zip" },
    );
    assert.equal(payload.fs_size_bytes, 100, "the game's own download is unchanged");
    assert.equal(payload.has_multiple_files, false);
  });

  it("is not shown to Argosy, which could not then download the game, but is served to it when picked", async () => {
    const host = hostWith(true);
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    const catalogue = new InMemoryCatalogue([game]);
    const ctx = (agent: string, query = "") => ({ host, catalogue, headers: { "User-Agent": agent }, query: new Query(query), signedIn: null }) as never;
    const listed = async (agent: string) => (bodyOf(await rom(ctx(agent), 7)) as { files: unknown[] }).files.length;
    assert.deepEqual([await listed("okhttp/4.12.0"), await listed("Go-http-client/1.1")], [1, 3]);
    const picked = await content(ctx("okhttp/4.12.0", "file_ids=9"), 7, "Shovel Knight - Treasure Trove - Pack 1 (USA) (DLC).zip");
    assert.match(String(picked.headers?.Location), /source=extra%3A1/);
    assert.equal((await content(ctx("okhttp/4.12.0", "file_ids=7"), 7, game.fsName)).status, 302, "the game's own file, as before");
  });

  it("is downloaded by itself through a source-scoped ticket, and resolved as its set's release", async () => {
    const host = hostWith(true);
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    await buildExtrasStep(host, "3ds", "B1", GAMES);
    const catalogue = { item: async (id: number) => (id === 7 ? game : null) };
    const fileId = 7 + 2; // the second extra: the game's own file is index 0
    const answer = await fileContent({ host, catalogue } as never, fileId, "Shovel Knight - Treasure Trove - Pack 1 (USA) (DLC).zip");
    assert.equal(answer.status, 302);
    assert.match(String(answer.headers?.Location), /source=extra%3A1/);
    assert.deepEqual(host.tickets.slice(-1)[0]?.wait, { maxSeconds: 1800 }, "an update or DLC download waits for its file too (ADR-0054)");
    const scope = readScope(new URL(String(answer.headers?.Location), "http://x").searchParams.get("source"));
    assert.deepEqual(scope, { kind: "extra", at: 1 }, "the ticket's scope reads back as the extra it was minted for");
    const resolved = await extraSource(host, { item: { id: "game.3ds.7" } }, scope.kind === "extra" ? scope.at : null);
    const source = resolved.sources[0]!;
    assert.deepEqual(
      { id: source.id, pattern: source.pattern, size: source.size, file: source.release?.file, infoHash: source.release?.infoHash },
      { id: "extra:1", pattern: "release", size: 11596627, file: "Shovel Knight - Treasure Trove - Pack 1 (USA) (DLC).zip", infoHash: HASH },
    );
  });
});
