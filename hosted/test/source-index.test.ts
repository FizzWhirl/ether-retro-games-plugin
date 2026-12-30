// The two-plugin prototype: the listing package copies a source plugin's index of a platform, and lists
// and downloads as the full plugin does from its own.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import type { MemoryHost as Memory } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { crc32 as zlibCrc32 } from "node:zlib";
import { utf8Encode } from "../src/sources/bytes.ts";
import type { Host } from "../src/host.ts";
import type { Part } from "../src/intake/resolve.ts";

// Before anything of the plugin is loaded: which package this is, is read once.
(globalThis as { __LISTING__?: boolean }).__LISTING__ = true;
const { MemoryHost } = await import("../src/testing/memory-host.ts");
const { indexSets, trustSets } = await import("../src/testing/platform-state.ts");
const { askedFirst, indexFiles, mirrorDue, mirrorEach, mirrorIndex } = await import("../src/intake/source-index.ts");
const { readShelf } = await import("../src/sources/source-plugins.ts");
const { trustedSets } = await import("../src/sources/trusted.ts");
const { chdSetAnswer, chdSetsToken } = await import("../src/intake/chd-set.ts");
const { discChd } = await import("../src/intake/disc-chd.ts");
const { configure, dispatch } = await import("../src/plugin.ts");
const { gameHints } = await import("../src/intake/items.ts");
const { IndexStore } = await import("../src/sources/store.ts");
const { sha1Hex } = await import("../src/sources/sha1.ts");
const { packRecords } = await import("../src/packed.ts");
const { listedFromSources } = await import("../src/intake/source-copies.ts");

const SET = "example_psx_chd";
const DISC = (n: number) => `Example Quest (USA) (Disc ${n})`;
const SIZE = (n: number) => 1_000 + n;
const CUE = (n: number): Part => ({ rom: `${DISC(n)}.cue`, sha1: String(n).repeat(40), crc32: "11111111", size: 100 }) as Part;

async function sourceWith(discs: readonly number[], fetchBytes?: number): Promise<Memory> {
  const host = new MemoryHost({ network: {}, ...(fetchBytes === undefined ? {} : { limits: { fetchBytes } }) });
  await indexSets(host, "psx", [{ identifier: SET, files: discs.map((n) => ({ name: `${DISC(n)}.chd`, size: SIZE(n), sha1: String(n).repeat(39) + "c", crc32: "0000000" + n })) }]);
  await trustSets(host, [{ slug: "psx", id: SET }]);
  return host;
}

type Files = Array<{ path: string; size?: number }>;
/** A listing host whose one source plugin holds `index()` and answers the lookups of `offers`. */
function listing(index: () => Promise<Files | "reading">, source: () => Memory, offers: (type: string, fields: Record<string, string>) => Files | "reading" = () => []) {
  const host = new MemoryHost({ network: {} });
  const asked = new Map<string, () => Promise<Files | "reading">>();
  const copied: string[] = [];
  const lookups: Array<{ type: string; fields: Record<string, string> }> = [];
  (host as unknown as { sources: unknown }).sources = {
    resolve: async (query: Record<string, any>) => {
      if (query.kind === "release_files") {
        const files = await asked.get(query.candidate.pluginRelease.id)!();
        return files === "reading" ? { started: true, candidates: [] } : { candidates: [{ files }] };
      }
      const { type, fields } = query.lookup;
      if (type !== "held") lookups.push({ type, fields });
      const id = JSON.stringify([type, fields]);
      asked.set(id, type === "held" ? index : async () => offers(type, fields));
      return { indexers: [{ indexerId: "plugin:example", status: "ok" }], candidates: [{ title: "x", indexer: "Example", pluginRelease: { plugin: "example", id } }] };
    },
  };
  host.http.fetchToCache = (async (request: { file: string }) => {
    copied.push(request.file.split("|")[0]!);
    const bytes = await source().cache.open(request.file.split("|")[1]!);
    return { blob: host.putBlob(bytes as Uint8Array), size: 1, crc32: "", md5: "", sha1: "", status: 200 };
  }) as never;
  return { host: host as unknown as Host, copied, lookups };
}
const soon = () => Date.now() + 5_000;

beforeEach(() => mock.method(console, "log", () => undefined));
afterEach(() => mock.restoreAll());

describe("a source plugin's index of a platform, copied by the listing plugin", () => {
  it("decides the same CHD of a disc as the full plugin, and copies only what changed after", async () => {
    let source = await sourceWith([1]);
    const { host, copied } = listing(async () => await indexFiles(source as unknown as Host, "psx"), () => source);
    const disc = (n: number) => ({ platformSlug: "psx", title: DISC(n), files: [CUE(n), { ...CUE(n), rom: `${DISC(n)}.bin` }] });
    assert.equal(await discChd(host, disc(1)), null, "nothing is known before the copy");
    assert.equal(await mirrorDue(host, "psx"), true);
    assert.equal(await mirrorIndex(host, "psx"), "copied");
    assert.equal(await mirrorDue(host, "psx"), false);
    assert.deepEqual([...(await trustedSets(host, "psx"))], [SET]);
    assert.equal((await discChd(host, disc(1)))?.size, SIZE(1));

    const first = copied.length;
    assert.equal(await mirrorIndex(host, "psx"), "same");
    assert.equal(copied.length, first, "nothing is copied twice");

    source = await sourceWith([1, 2]);
    assert.equal(await mirrorIndex(host, "psx"), "copied");
    assert.equal((await discChd(host, disc(2)))?.size, SIZE(2));
  });

  it("goes by the source plugin's download limit, which is the one that downloads", async () => {
    const source = await sourceWith([1], SIZE(1) - 1);
    const { host } = listing(async () => await indexFiles(source as unknown as Host, "psx"), () => source);
    await mirrorIndex(host, "psx");
    assert.equal(await discChd(host, { platformSlug: "psx", title: DISC(1), files: [CUE(1), { ...CUE(1), rom: `${DISC(1)}.bin` }] }), null);
  });

  it("keeps what it had while the source plugin reads its sets, or is gone", async () => {
    const source = await sourceWith([1]);
    let state: "reading" | "there" | "gone" = "there";
    const { host } = listing(async () => (state === "reading" ? "reading" : state === "gone" ? [] : await indexFiles(source as unknown as Host, "psx")), () => source);
    await mirrorIndex(host, "psx");
    state = "reading";
    assert.deepEqual(await mirrorEach(host, ["psx"], () => true, assert.fail), { copied: [], reading: 1, left: 0 });
    assert.equal((await readShelf(host, "psx"))?.reading, true, "asked again soon");
    state = "gone";
    assert.equal(await mirrorIndex(host, "psx"), "none");
    assert.deepEqual([...(await trustedSets(host, "psx"))], [SET]);
  });

  it("goes by the index the full plugin left until the first copy", async () => {
    const { host } = listing(async () => "reading", () => assert.fail());
    await trustSets(host, [{ slug: "psx", id: SET }]);
    await mirrorIndex(host, "psx");
    assert.deepEqual([...(await trustedSets(host, "psx"))], [SET]);
  });
});

describe("a listed file whole, from a source plugin", () => {
  const ask = { platformSlug: "psx", title: DISC(1), part: CUE(1), what: "chd" as const, size: SIZE(1) };
  const answerOf = async (files: Files | "reading") => {
    const { host } = listing(async () => [], () => assert.fail(), () => files);
    const gone: string[] = [];
    const answer = (await listedFromSources(host, ask, "chd", "a.zip", soon(), async (why) => gone.push(why))) as { sources: Array<{ id: string; size?: number; mime?: string }>; pending?: true };
    return { answer, gone };
  };

  it("is served at the size listed, waited for while it is got, and noted when there is none", async () => {
    const ready = await answerOf([{ path: "a.chd", size: SIZE(1) }]);
    assert.deepEqual(ready.answer.sources.map((source) => [source.id, source.size, source.mime]), [["chd", SIZE(1), "application/zip"]], "as an archive, which Ether then does not open");
    assert.equal(ready.gone.length, 0);
    const waiting = await answerOf("reading");
    assert.equal(waiting.answer.pending, true);
    assert.equal(waiting.gone.length, 0);
    for (const files of [[], [{ path: "a.chd", size: 5 }]]) {
      const none = await answerOf(files);
      assert.equal(none.answer.sources.length, 0);
      assert.equal(none.gone.length, 1, "another size than the client was told is not served");
    }
  });

  it("lists the platform anew, before the others, when a listed copy is not to be had", async () => {
    let source = await sourceWith([1]);
    const { host } = listing(async () => await indexFiles(source as unknown as Host, "psx"), () => source, () => []);
    await mirrorIndex(host, "psx");
    const before = await chdSetsToken(host, "psx");
    assert.deepEqual(await askedFirst(host, ["gba", "psx"]), ["gba", "psx"]);
    // The source plugin can no longer fetch from the set, as with one for signed-in accounts and no sign-in.
    source = await sourceWith([1]);
    await trustSets(source, [{ slug: "psx", id: "another_set" }]);
    const refused = (await listedFromSources(host, ask, "chd", "a.zip", soon(), async () => undefined)) as { sources: object[]; pending?: true };
    assert.deepEqual([refused.sources.length, refused.pending], [0, undefined]);
    assert.equal(await mirrorDue(host, "psx"), true);
    assert.deepEqual(await askedFirst(host, ["gba", "psx"]), ["psx", "gba"]);
    assert.equal(await mirrorIndex(host, "psx"), "copied");
    assert.deepEqual([...(await trustedSets(host, "psx"))], ["another_set"]);
    assert.notEqual(await chdSetsToken(host, "psx"), before, "which publishes the platform again");
  });

  it("makes the ZIP of a game's CHDs once every disc is there", async () => {
    const ready = new Set([1]);
    const { host, lookups } = listing(async () => [], () => assert.fail(), (_type, fields) => {
      const n = Number(/Disc (\d)/.exec(fields.file!)![1]);
      return ready.has(n) ? [{ path: "a.chd", size: SIZE(n) }] : "reading";
    });
    const chds = [1, 2].map((n) => ({ rom: `${DISC(n)}.chd`, size: SIZE(n), crc32: "0000000" + n }));
    const discs = [1, 2].map((n) => ({ disc: n, sheet: CUE(n).rom, sheetSha1: CUE(n).sha1, identifier: SET, path: `${DISC(n)}.chd` }));
    const request = (part: unknown) => ({ platformSlug: "psx", title: "Example Quest (USA)", zipName: "Example Quest (USA)", chds, discs, part }) as never;
    const header = (await chdSetAnswer(host, request({ zipRun: 0 }), soon())) as { sources: object[]; pending?: true };
    assert.equal(header.pending, true, JSON.stringify(header));
    assert.equal(new Set(lookups.map((each) => each.fields.file)).size, 2, "both discs are asked for at once");
    ready.add(2);
    const started = (await chdSetAnswer(host, request({ zipRun: 0 }), soon())) as { sources: object[]; pending?: true };
    assert.equal(started.sources.length, 1, JSON.stringify(started));
    const second = (await chdSetAnswer(host, request({ disc: 1 }), soon())) as { sources: Array<{ size: number }> };
    assert.equal(second.sources[0]?.size, SIZE(2));
  });
});

describe("a disc whose catalogue record lacks a track its sheet names", () => {
  it("is completed from the disc's own archive, got from a source plugin, and then served", async () => {
    const TITLE = "Two Discs (USA)";
    const name = (disc: number) => `${TITLE} (Disc ${disc})`;
    const sheet = (disc: number, tracks: number[]) => utf8Encode(tracks.map((n) => `FILE "${name(disc)} (Track ${n}).bin" BINARY\r\n  TRACK 0${n} ${n === 1 ? "MODE2/2352" : "AUDIO"}\r\n    INDEX 01 00:00:00\r\n`).join(""));
    const track = (disc: number, n: number) => new Uint8Array(100 + disc * 10 + n).fill(disc * 10 + n);
    const files = new Map<string, Uint8Array>([
      [`${name(1)}.cue`, sheet(1, [1, 2])], [`${name(1)} (Track 1).bin`, track(1, 1)],
      [`${name(2)}.cue`, sheet(2, [1])], [`${name(2)} (Track 1).bin`, track(2, 1)],
    ]);
    const zip = zipBuild([{ name: `${name(1)}.cue`, data: files.get(`${name(1)}.cue`)! }, ...[1, 2].map((n) => ({ name: `${name(1)} (Track ${n}).bin`, data: track(1, n) }))]);
    const source = new MemoryHost({ network: {} });
    const made = listing(async () => [], () => source, (type, fields) => {
      if (type === "set") return [];
      const bytes = type === "whole" ? zip : files.get(fields.file!);
      return bytes === undefined ? [] : [{ path: `${type}|${source.putBlob(bytes)}`, size: bytes.length }];
    });
    const host = made.host as unknown as Memory;
    const copy = host.http.fetchToCache;
    host.http.fetchToCache = (async (request: { file: string }) => {
      const got = await copy(request as never);
      const bytes = (await host.cache.open(got.blob)) as Uint8Array;
      return { ...got, size: bytes.length, sha1: sha1Hex(bytes) };
    }) as never;
    await indexSets(made.host, "psx", [{ identifier: SET, files: [{ name: `${name(1)}.zip`, size: zip.length }] }]);
    await trustSets(made.host, [{ slug: "psx", id: SET }]);
    const parts = [...files].map(([rom, data]) => ({ rom, size: data.length, sha1: sha1Hex(data), crc32: zlibCrc32(data).toString(16).padStart(8, "0"), region: "USA", revision: "" }));
    const store = new IndexStore(host.kv, made.host);
    const packed = packRecords(parts);
    await store.writePlatform({ slug: "psx", label: "PSX", games: 1, records: 1, source: { url: "https://example.test/psx.xml", authority: "test", license: "test", header: "psx" }, rejected: 0 }, packed.sha1, packed.crc32, [{ id: 4242, title: TITLE, parts }], [4242]);
    configure({ host: made.host });
    const item = { id: "game.psx.4242", level: "game", playable: true, title: TITLE, fields: { platformSlug: "psx", size: 1 }, hints: gameHints("psx", (await store.gameById("psx", 4242))!) };
    const resolve = async (hints: unknown) => bodyOf(await dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: JSON.stringify({ libraryKey: "lib", item: { ...item, hints }, partIndex: 0 }) })) as { sources: unknown[]; job?: string };
    assert.equal((await resolve(item.hints)).job, "/ether/job/prepare-item", "no source has the whole set, so this plugin completes it");
    let continuation: object | undefined;
    for (let call = 0; call < 12; call += 1) {
      const step = bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: JSON.stringify({ libraryKey: "lib", item, partIndex: 0, continuation }) })) as { done?: boolean; continuation?: object };
      if (step.done === true) break;
      continuation = step.continuation;
    }
    const game = (await store.gameById("psx", 4242))!;
    assert.deepEqual(game.parts.map((part) => part.rom).slice(4), [`${name(1)} (Track 2).bin`]);
    assert.equal((await resolve(gameHints("psx", game))).sources.length, 1);
    assert.equal(made.copied.filter((each) => each === "whole").length, 1);
  });
});
