// The Marketplace edition's library as it is shipped, told by a source plugin what there is of each game
// (`editions/stock.ts`, ADR-0128): the modules both editions share are built here as `marketplace.mjs` builds them.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import { build } from "esbuild";

// @ts-expect-error -- a build script without types
import { marketplaceSources } from "../src/editions/marketplace.mjs";
import type { Game } from "../src/catalogue.ts";
import { copyUrl, withOrigin, type StockCensus, type StockHead } from "../src/editions/stock.ts";
import { BUILD_STARTED_KEY } from "../src/intake/build-run.ts";
import { gameHints } from "../src/intake/items.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { platformId } from "../src/romm/payload.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const HOSTED = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXPORTS = `
export { configure, dispatch } from "./src/plugin.ts";
export { maintain } from "./src/intake/maintain.ts";
export { decideCopy } from "./src/intake/listed-copy.ts";
export { refreshStock, withFileDigest, platformFields } from "./src/editions/stock-refresh.ts";
export { Stock, forgetStock, indexedChds, debridDisc, heldExactly, heldNamed, indexBuiltAt, setsOn } from "./src/editions/stock-list.ts";
export { stockRecord, copyRequest } from "./src/editions/stock-record.ts";
export { countGames, readCensus } from "./src/editions/stock-census.ts";
export { buildExtrasStep, extrasOf } from "./src/sources/extras-index.ts";
export { extraSource } from "./src/routes/kinds.ts";
export { sourceLabel, wireSource } from "./src/sources/source-label.ts";
export { fromSourcePlugins, debridCopy, forgetSourcePlugins } from "./src/intake/source-plugins.ts";
export { sourceRows, censusTotals } from "./src/intake/health-view.ts";
export { BlobStore } from "./src/sources/blob.ts";
export { publishedSelection } from "./src/intake/publish.ts";
export { clearReleaseFilesMemo } from "./src/sources/release-files.ts";
export { resetDiscards } from "./src/sources/discard.ts";
export { publishWork, readPlatformState } from "./src/intake/platform-state.ts";
`;
type Library = typeof import("../src/plugin.ts") &
  typeof import("../src/intake/maintain.ts") &
  typeof import("../src/intake/platform-state.ts") &
  typeof import("../src/intake/listed-copy.ts") &
  typeof import("../src/editions/stock-refresh.ts") &
  typeof import("../src/editions/stock-list.ts") &
  typeof import("../src/editions/stock-record.ts") &
  typeof import("../src/editions/stock-census.ts") &
  typeof import("../src/sources/extras-index.ts") &
  typeof import("../src/routes/kinds.ts") &
  typeof import("../src/sources/source-label.ts") &
  typeof import("../src/intake/source-plugins.ts") &
  typeof import("../src/intake/health-view.ts") &
  typeof import("../src/sources/blob.ts") &
  typeof import("../src/intake/publish.ts") &
  typeof import("../src/sources/discard.ts") &
  typeof import("../src/sources/release-files.ts");

let library: Library;
let folder: string;

const PLUGIN = "other.sources";
const FROM = { copies: "Some Archive", torrents: "Some Tracker" };
const HASH = "5123456789abcdef0123456789abcdef01234567";
const MAGNET = `magnet:?xt=urn:btih:${HASH}`;
const head = (slug: string, more: Partial<StockHead> = {}): StockHead => ({ v: 1, slug, signedIn: true, sources: ["Some Archive", "Some Tracker"], from: FROM, archives: 3, torrents: [[HASH, MAGNET, 9]], ...more });

/** A list as the source plugin writes one. */
function listText(top: StockHead, census: StockCensus, rows: Record<string, unknown>): string {
  return [JSON.stringify(top), `n\t${JSON.stringify(census)}`, ...Object.keys(rows).sort().map((key) => `${key}\t${JSON.stringify(rows[key])}`)].join("\n");
}

/** Put a list where a refresh leaves it. */
async function hold(host: MemoryHost, slug: string, text: string, extras?: object, revision = "0123456789ab"): Promise<void> {
  const more = extras === undefined ? {} : { extras: { file: `${slug}.${revision}.extras.json`, ref: host.putBlob(utf8Encode(JSON.stringify(extras))) } };
  const top = JSON.parse(text.split("\n")[0]!) as StockHead;
  await host.kv.put("stock:v1", JSON.stringify({ plugin: PLUGIN, from: top.from, platforms: { [slug]: { file: `${slug}.${revision}.txt`, ref: host.putBlob(utf8Encode(text)), signedIn: top.signedIn, at: 1, ...more } } }));
}

type Query = { kind: string; lookup?: { type: string; fields: Record<string, string> }; candidate?: { infoHash?: string; pluginRelease?: { id: string } } };
function answering(host: MemoryHost, answer: (query: Query) => unknown): Query[] {
  const asked: Query[] = [];
  const resolve = async (query: Query) => {
    const id = query.candidate?.pluginRelease?.id;
    if (query.kind === "release_files" && id?.startsWith("copy.")) return { candidates: [{ files: [{ path: id.slice(id.lastIndexOf("/") + 1) }] }] };
    asked.push(query);
    return answer(query);
  };
  (host as unknown as { sources: unknown }).sources = { resolve };
  return asked;
}

/** The files `copy:` releases answer, by `<set>/<path>`; what was fetched is in `host.cached`. */
function copies(files: Record<string, Uint8Array>): MemoryHost {
  const host = new MemoryHost({
    respond: (request) => {
      const release = (request as unknown as { release?: { plugin: string; id: string } }).release;
      if (release === undefined) return undefined;
      const body = release.plugin === PLUGIN ? files[release.id.slice("copy.".length)] : undefined;
      return body === undefined ? { status: 404, body: "" } : { status: 200, body };
    },
  });
  answering(host, () => ({}));
  return host;
}

const bodyOf = (response: { body: unknown }): any => (typeof response.body === "string" ? JSON.parse(response.body) : response.body);
const gameOf = (platformSlug: string, title: string, files: Array<{ rom: string; sha1: string; crc32: string; size: number }>): Game =>
  ({ id: 41, platformSlug, title, fsName: title, region: "USA", revision: "", parts: files.map(({ rom, ...rest }) => ({ romName: rom, md5: "", ...rest })) }) as Game;
const listed = async (platformSlug: string) =>
  bodyOf(await library.dispatch({ method: "GET", path: `/api/roms?platform_ids=${platformId(platformSlug)}&limit=10`, headers: { "User-Agent": "okhttp/4.12.0" } })).items[0];
const request = (platformSlug: string, title: string, files: ReadonlyArray<{ rom: string }>, source?: string) =>
  JSON.stringify({
    libraryKey: "lib",
    item: { id: `game.${platformSlug}.41`, title, hints: gameHints(platformSlug, { title, parts: files } as unknown as Parameters<typeof gameHints>[1]) },
    partIndex: 0,
    ...(source === undefined ? {} : { source }),
  });

before(async () => {
  folder = mkdtempSync(join(tmpdir(), "marketplace-"));
  const { outputFiles } = await build({
    stdin: { contents: EXPORTS, resolveDir: HOSTED, loader: "ts" },
    bundle: true, write: false, format: "esm", platform: "neutral", target: ["es2022"], logLevel: "silent", plugins: [marketplaceSources(HOSTED) as never],
  });
  writeFileSync(join(folder, "library.mjs"), outputFiles[0]!.text);
  library = (await import(pathToFileURL(join(folder, "library.mjs")).href)) as Library;
});
after(() => rmSync(folder, { recursive: true, force: true }));
beforeEach(() => {
  mock.method(console, "log", () => undefined);
  library.forgetStock();
  library.forgetSourcePlugins();
  library.clearReleaseFilesMemo();
});
afterEach(() => mock.restoreAll());

describe("a source plugin's list", () => {
  const rows: Record<string, unknown> = {};
  for (let n = 0; n < 500; n++) rows[`g:${sha1Hex(utf8Encode(String(n)))}`] = [1, n];
  rows["c:example (usa)"] = ["set", "Example (USA).chd", 5, "00000001", "c".repeat(40)];
  rows["z:example é (usa).cue"] = [["set", "Example.zip", 7], [0, "Example.zip", 7, "Set/", "Set/Example.zip", 12]];

  it("finds every row by its key, and none that is not there", () => {
    const stock = new library.Stock(listText(head("psx"), { 41: 1 }, rows));
    for (let n = 0; n < 500; n++) assert.equal(stock.game(sha1Hex(utf8Encode(String(n))).toUpperCase(), "Any")?.[1], n);
    assert.equal(stock.game("0".repeat(40), "Any"), null);
    assert.equal(stock.game("f".repeat(40), "Any"), null);
    assert.equal(stock.chd("Example (USA)")?.size, 5);
    assert.equal(stock.disc("Example É (USA).cue")?.[0]?.[1], "Example.zip");
    assert.deepEqual(stock.census(), { 41: 1 });
    assert.deepEqual([...stock.chds().keys()], ["example (usa)"]);
  });

  it("answers a file by the title asked for, where the catalogue has several", () => {
    const sha1 = "b".repeat(40);
    const rows = { [`g:${"a".repeat(40)}`]: [1, null], [`g:${sha1}`]: [2, null], [`g:${sha1}|Other (USA)`]: [0, null], [`g:${sha1}|Third`]: [2, 1], [`g:${"c".repeat(40)}`]: [1, 1] };
    const stock = new library.Stock(listText(head("gb"), {}, rows));
    assert.deepEqual(["Example (USA)", "Other (USA)", "Third"].map((title) => stock.game(sha1, title)), [[2, null], [0, null], [2, 1]]);
    assert.deepEqual(stock.game("c".repeat(40), "Third"), [1, 1]);
    assert.equal(stock.game("d".repeat(40), "Third"), null);
  });

  it("reads a list with nothing in it, and refuses another version's", () => {
    for (const text of [listText(head("psx"), {}, {}), JSON.stringify(head("psx"))]) {
      const stock = new library.Stock(text);
      assert.deepEqual([stock.game("a".repeat(40), "Any"), stock.chd("x"), stock.chds().size, stock.census()], [null, null, 0, {}]);
    }
    assert.throws(() => new library.Stock(listText({ ...head("psx"), v: 2 as 1 }, {}, {})));
  });

  it("decides what a game is listed as, and leaves out a copy found wrong", async () => {
    const host = new MemoryHost();
    const sha1 = (digit: string): string => digit.repeat(40);
    const quicker = { kind: "zip", identifier: "set", name: "Game.zip", size: 9, proven: null, debrid: null };
    await hold(host, "snes", listText(head("snes"), {}, { [`g:${sha1("a")}`]: [2, quicker], [`g:${sha1("b")}`]: [1, 1], [`g:${sha1("c")}`]: [1, { torrent: [0, "Only.zip", 8, "Set/", "Set/Only.zip", 3] }] }));
    const decide = async (digit: string) => await library.decideCopy(host, { platformSlug: "snes", title: "Game", part: { rom: "Game.sfc", sha1: sha1(digit) } });
    const listed = await decide("a");
    assert.deepEqual(listed.kind === "quicker" && [listed.archive.url, listed.archive.size], [copyUrl("set", "Game.zip"), 9]);
    assert.equal((await decide("b")).kind, "proven");
    const torrent = await decide("c");
    assert.deepEqual(torrent.kind === "debrid" && [torrent.copy.infoHash, torrent.copy.id], [HASH, 3]);
    assert.equal((await decide("d")).kind, "unproven");
    const games = new Map(["a", "b", "d"].map((digit) => [digit, { title: "Game", parts: [{ rom: "Game.sfc", sha1: sha1(digit) }] }])) as never;
    assert.deepEqual(await library.heldExactly(host, "snes", games), { next: null, held: ["b"] });
    const named = new Map() as never as Map<string, { held: boolean }>;
    await library.heldNamed(host, "snes", games, named as never);
    assert.deepEqual([...named.keys()], ["a"]);
  });
});

describe("games only a member of the source's site gets", () => {
  it("are left out without publishing the platform again in every slice", async () => {
    const host = new MemoryHost();
    const store = { platform: async () => ({ builtAt: "1", accountOnly: [7] }), lost: async () => false, probe: async () => true } as never;
    const status = { platforms: { nds: { state: "ingested" } } } as never;
    const wanted = { now: 0, shape: "s", selection: "off:x", signedIn: false, art: "a", format: 1, dumps: false, failedRetryMs: 0, freshnessMs: 0, indexRefreshMs: 0 };
    await host.kv.put("publish:v1:nds", JSON.stringify({ ids: [], games: 0, builtAt: "1", shape: "s", art: "a", selection: library.publishedSelection("off:x", true) }));
    const state = await library.readPlatformState(host, store, status, { slug: "nds" });
    assert.equal(library.publishWork(state, wanted), null);
    assert.equal(library.publishWork(state, { ...wanted, signedIn: true })?.selection, true);
  });
});

describe("the lists' refresh", () => {
  const texts: Record<string, string> = {};
  let listing: Array<{ path: string }>;
  const host = () => {
    const made = new MemoryHost({ respond: (asked) => {
      const { file } = asked as unknown as { file?: string };
      return file === undefined ? undefined : texts[file] === undefined ? { status: 404, body: "" } : { status: 200, body: texts[file]! };
    } });
    const plugins = [{ indexerId: `plugin:${PLUGIN}` }];
    const asked = answering(made, ({ kind }) =>
      kind === "indexers" ? { indexers: plugins } : kind === "indexer_search" ? { candidates: [{ title: "Lists", pluginRelease: { plugin: PLUGIN, id: "stock.1" } }] } : { candidates: [{ files: listing }] });
    return { host: made, asked, plugins };
  };
  beforeEach(() => {
    texts["snes.aaaaaaaaaaaa.txt"] = listText(head("snes"), {}, {});
    texts["snes.bbbbbbbbbbbb.txt"] = listText(head("snes", { signedIn: false }), {}, {});
    texts["psx.cccccccccccc.txt"] = listText(head("psx"), {}, {});
    listing = [{ path: "snes.aaaaaaaaaaaa.txt" }, { path: "psx.cccccccccccc.txt" }];
  });

  it("fetches a list once until it is another, with only what Ether takes for a release", async () => {
    const { host: made, asked } = host();
    const run = async () => await library.refreshStock(made, ["snes", "psx"], Date.now() + 5_000);
    assert.deepEqual(await run(), { changed: ["snes", "psx"], left: 0 });
    assert.deepEqual(asked.find(({ kind }) => kind === "indexer_search")!.lookup, { type: "stock", fields: { platforms0: "snes,psx" } });
    assert.deepEqual(Object.keys(made.cached[0]!).sort(), ["file", "libraryKey", "name", "release", "timeoutMs"]);
    assert.deepEqual(await run(), { changed: [], left: 0 });
    listing = [{ path: "snes.bbbbbbbbbbbb.txt" }];
    assert.deepEqual(await run(), { changed: ["snes"], left: 0 });
    assert.equal(made.cached.length, 3);
    const record = (await library.stockRecord(made))!;
    assert.deepEqual([record.from, Object.keys(record.platforms), record.platforms.snes!.signedIn], [FROM, ["snes", "psx"], false]);
  });

  it("stops when its time is up and says what is left, keeps an older list it cannot replace, and drops all with the source plugin gone", async () => {
    const { host: made, plugins } = host();
    assert.deepEqual(await library.refreshStock(made, ["snes", "psx"], Date.now() - 1), { changed: [], left: 2 });
    await library.refreshStock(made, ["snes"], Date.now() + 5_000);
    texts["snes.dddddddddddd.txt"] = "not a list";
    listing = [{ path: "snes.dddddddddddd.txt" }];
    assert.deepEqual((await library.refreshStock(made, ["snes"], Date.now() + 5_000)).changed, []);
    assert.equal((await library.stockRecord(made))!.platforms.snes!.file, "snes.aaaaaaaaaaaa.txt");
    plugins.length = 0;
    assert.deepEqual((await library.refreshStock(made, ["snes"], Date.now() + 5_000)).changed, ["snes"]);
    assert.equal(await library.setsOn(made), false);
  });

  it("takes no list with a row it could not read later", async () => {
    const sha1 = "a".repeat(40);
    const wrong: Record<string, unknown>[] = [{ [`g:${sha1}`]: [3, null] }, { [`g:${sha1}`]: [1, { kind: "zip" }] }, { "c:x": ["set", "x.chd"] }, { "z:x.cue": "x" }, { "z:x.cue": [null, [0, "x.zip"]] }];
    for (const rows of wrong) assert.throws(() => new library.Stock(listText(head("snes"), {}, rows)).check(), JSON.stringify(rows));
    assert.throws(() => new library.Stock(`${listText(head("snes"), {}, {})}\ng:${sha1}\t[1,`).check());
    assert.throws(() => new library.Stock(`${listText(head("snes"), {}, {})}\nz:b\t[null,null]\nc:a\t["","",1,"",""]`).check(), /order/);
    const { host: made } = host();
    await library.refreshStock(made, ["snes"], Date.now() + 5_000);
    texts["snes.dddddddddddd.txt"] = listText(head("snes"), {}, wrong[0]!);
    listing = [{ path: "snes.dddddddddddd.txt" }];
    assert.deepEqual((await library.refreshStock(made, ["snes"], Date.now() + 5_000)).changed, []);
    assert.equal((await library.stockRecord(made))!.platforms.snes!.file, "snes.aaaaaaaaaaaa.txt");
  });

  it("keeps to the source plugin it knows while that is on, and takes all of another's in its place after", async () => {
    const { host: made, plugins } = host();
    await library.refreshStock(made, ["snes", "psx"], Date.now() + 5_000);
    const { resolve } = (made as unknown as { sources: unknown }).sources as { resolve: (query: Query) => Promise<unknown> };
    const other = { candidates: [{ title: "Lists", pluginRelease: { plugin: "third.sources", id: "stock.1" } }] };
    (made as unknown as { sources: unknown }).sources = { resolve: async (query: Query) => (query.kind === "indexer_search" ? other : await resolve(query)) };
    plugins.push({ indexerId: "plugin:third.sources" });
    listing = [{ path: "snes.bbbbbbbbbbbb.txt" }];
    const run = async () => await library.refreshStock(made, ["snes", "psx"], Date.now() + 5_000);
    assert.deepEqual(await run(), { changed: [], left: 0 });
    assert.deepEqual(Object.keys((await library.stockRecord(made))!.platforms), ["snes", "psx"]);
    const refs = Object.values((await library.stockRecord(made))!.platforms).map(({ ref }) => ref);
    plugins.shift();
    library.resetDiscards();
    assert.deepEqual((await run()).changed, ["snes"]);
    const record = (await library.stockRecord(made))!;
    assert.deepEqual([record.plugin, Object.keys(record.platforms)], ["third.sources", ["snes"]]);
    for (const ref of refs) await assert.rejects(async () => await made.cache.read(ref, { offset: 0, length: 1 }));
  });

  it("publishes a platform again after the cache let go of its list, whose sign-in is as old as it was", async () => {
    const { host: made } = host();
    const run = async () => await library.refreshStock(made, ["snes"], Date.now() + 5_000);
    await run();
    const [before, record] = [await library.indexBuiltAt(made, "snes"), (await library.stockRecord(made))!];
    await run();
    assert.equal(await library.indexBuiltAt(made, "snes"), before);
    await made.cache.delete(record.platforms.snes!.ref);
    assert.deepEqual((await run()).changed, ["snes"]);
    assert.notEqual(await library.indexBuiltAt(made, "snes"), before);
    assert.equal((await library.stockRecord(made))!.platforms.snes!.at, record.platforms.snes!.at);
  });

  it("names the platforms in fields no longer than Ether takes", () => {
    const slugs = PINNED_PLATFORMS.map(({ slug }) => slug);
    const fields = library.platformFields(slugs);
    assert.deepEqual(Object.values(fields).join(",").split(","), slugs);
    assert.ok(Object.values(fields).every((field) => field.length <= 256));
  });

  it("asks the source plugin for a torrent file's checksum, and refuses one of another size", async () => {
    const { host: made } = host();
    await hold(made, "snes", texts["snes.aaaaaaaaaaaa.txt"]!);
    const copy = { set: "Set/", name: "a.zip", size: 5, infoHash: HASH, magnet: MAGNET, fileCount: 2, file: "a.zip", id: 7 };
    answering(made, ({ candidate }) => ({ candidates: [{ files: candidate!.pluginRelease!.id === "sum.7" ? [{ path: "e".repeat(40), size: 5 }] : [] }] }));
    assert.equal((await library.withFileDigest(made, copy))!.sha1, "e".repeat(40));
    assert.equal(await library.withFileDigest(made, { ...copy, size: 6 }), null);
  });

  it("asks for a copy by its place in the set", async () => {
    const { host: made } = host();
    await hold(made, "snes", texts["snes.aaaaaaaaaaaa.txt"]!);
    const { release, file } = (await library.copyRequest(made, copyUrl("set", "USA/Game (USA).zip"), "key", "Game", 5)) as never as { release: object; file: string };
    assert.deepEqual([release, file], [{ plugin: PLUGIN, id: "copy.set/USA/Game (USA).zip" }, "Game (USA).zip"]);
    await assert.rejects(library.copyRequest(made, copyUrl("set", "x".repeat(600)), "key", "Game", 5), /too long/);
  });
});

describe("a game the source plugin lists", () => {
  it("as a disc's CHD is listed, fetched and served as that CHD, by the name of where it came from", async () => {
    const title = "Example (USA)";
    const files = ["cue", "bin"].map((kind, at) => ({ rom: `${title}.${kind}`, sha1: String(at + 1).repeat(40), crc32: "11111111", size: 100 + at }));
    const chd = new Uint8Array([...utf8Encode("MComprHD"), 0, 0, 0, 124, 0, 0, 0, 5, ...utf8Encode("cdlzcdzlcdfl"), ...new Array(5_000).fill(7)]);
    const host = copies({ [`chds/USA/${title}.chd`]: chd });
    await hold(host, "psx", listText(head("psx"), {}, { [`c:${title.toLowerCase()}`]: ["chds", `USA/${title}.chd`, chd.length, "", "c".repeat(40)] }));
    library.configure({ host, catalogue: new InMemoryCatalogue([gameOf("psx", title, files)]) });
    const entry = await listed("psx");
    assert.deepEqual([entry.fs_name, entry.fs_size_bytes, entry.files.length], [`${title}.chd`, chd.length, 1]);
    const body = request("psx", title, files, "chd");
    const ask = async () => bodyOf(await library.dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body }));
    assert.equal((await ask()).pending, true);
    assert.equal(bodyOf(await library.dispatch({ method: "POST", path: "/ether/job/prepare-item", body })).done, true);
    const { sources: [source] } = await ask();
    assert.deepEqual([source.size, source.label], [chd.length, "Some Archive · matched by name"]);
    assert.ok(source.blobRef.startsWith("blob:"));
  });

  it("is waited for while the source plugin downloads it, and is not passed by for that", async () => {
    const title = "Example (USA)";
    const files = ["cue", "bin"].map((kind, at) => ({ rom: `${title}.${kind}`, sha1: String(at + 1).repeat(40), crc32: "11111111", size: 100 + at }));
    const chd = new Uint8Array([...utf8Encode("MComprHD"), 0, 0, 0, 124, 0, 0, 0, 5, ...utf8Encode("cdlzcdzlcdfl"), ...new Array(5_000).fill(7)]);
    const host = copies({ [`chds/${title}.chd`]: chd });
    const { resolve } = (host as unknown as { sources: { resolve: (query: Query) => Promise<unknown> } }).sources;
    let preparing = true;
    (host as unknown as { sources: unknown }).sources = { resolve: async (query: Query) => (preparing && query.kind === "release_files" ? { started: true } : await resolve(query)) };
    await hold(host, "psx", listText(head("psx"), {}, { [`c:${title.toLowerCase()}`]: ["chds", `${title}.chd`, chd.length, "", "c".repeat(40)] }));
    library.configure({ host, catalogue: new InMemoryCatalogue([gameOf("psx", title, files)]) });
    const body = request("psx", title, files, "chd");
    const job = async () => bodyOf(await library.dispatch({ method: "POST", path: "/ether/job/prepare-item", body }));
    const waiting = await job();
    assert.ok(waiting.done !== true && waiting.continueInMs > 0 && waiting.continuation.waiting === true, JSON.stringify(waiting));
    preparing = false;
    assert.equal((await job()).done, true);
    assert.equal((await listed("psx")).fs_name, `${title}.chd`);
  });

  it("as a set's own archive is fetched and played as it, by Ether's own player too", async () => {
    const [title, slug] = ["Example Quest (USA)", "snes"];
    const files = [{ rom: `${title}.sfc`, sha1: "a".repeat(40), crc32: "0a1b2c3d", size: 4_000 }];
    const archive = new Uint8Array(300).fill(3);
    const host = copies({ [`set/${title}.zip`]: archive });
    answering(host, ({ kind }) => (kind === "indexers" ? { indexers: [{ indexerId: `plugin:${PLUGIN}` }] } : { candidates: [] }));
    await hold(host, slug, listText(head(slug), {}, { [`g:${files[0]!.sha1}`]: [2, { kind: "zip", identifier: "set", name: `${title}.zip`, size: archive.length, proven: null, debrid: null }] }));
    library.configure({ host, catalogue: new InMemoryCatalogue([gameOf(slug, title, files)]) });
    assert.equal((await listed(slug)).files[0].file_name, `${title}.zip`);
    const body = request(slug, title, files);
    const ask = async () => bodyOf(await library.dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body }));
    assert.equal((await ask()).pending, true);
    await library.dispatch({ method: "POST", path: "/ether/job/prepare-item", body });
    const { sources: [source] } = await ask();
    assert.deepEqual([source?.size, source?.label], [archive.length, "Some Archive · matched by name"]);
  });

  it("as a disc's own ZIP is fetched and served whole, or from the debrid service at once when it holds it", async () => {
    const title = "Example (USA)";
    const files = ["cue", "bin"].map((kind, at) => ({ rom: `${title}.${kind}`, sha1: String(at + 1).repeat(40), crc32: "11111111", size: 100 + at }));
    const zip = zipBuild(files.map(({ rom, size }) => ({ name: rom, data: new Uint8Array(size).fill(1) })));
    const host = copies({ [`discs/${title}.zip`]: zip });
    const row = [["discs", `${title}.zip`, zip.length], [0, `${title}.zip`, zip.length, "Set/", `${title}.zip`, 0]];
    await hold(host, "psx", listText(head("psx"), {}, { [`z:${title.toLowerCase()}.cue`]: row }));
    library.configure({ host, catalogue: new InMemoryCatalogue([gameOf("psx", title, files)]) });
    const body = request("psx", title, files, "archive");
    const ask = async () => bodyOf(await library.dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body }));
    assert.equal((await ask()).pending, true);
    await library.dispatch({ method: "POST", path: "/ether/job/prepare-item", body });
    const { sources: [source] } = await ask();
    assert.deepEqual([source.size, source.label, source.mime], [zip.length, "Some Archive · matched by name", "application/zip"]);
    const blobs = new library.BlobStore(host, LIBRARY_KEY);
    assert.deepEqual((await blobs.archiveForChecking(copyUrl("discs", `${title}.zip`), "x.zip")).members.map(({ name }) => name), files.map(({ rom }) => rom), "a disc's missing tracks are read from the same file");

    const other = copies({});
    await hold(other, "psx", listText(head("psx"), {}, { [`z:${title.toLowerCase()}.cue`]: [null, row[1]] }));
    answering(other, ({ kind }) => (kind === "release_files" ? { candidates: [{ infoHash: HASH, cached: true, files: [{ index: 0, path: `Set/${title}.zip`, size: zip.length }] }] } : { indexers: [], candidates: [] }));
    library.configure({ host: other, catalogue: new InMemoryCatalogue([gameOf("psx", title, files)]) });
    const { sources: [held] } = await ask();
    assert.deepEqual([held?.release?.magnet, held?.size], [MAGNET, zip.length]);
    assert.match(held.label, /^Some Tracker via .* · matched by name$/);
  });

  it("streams the discs of a game from the debrid service when it holds every one", async () => {
    const title = "Example Quest (USA)";
    const files = [1, 2].map((disc) => ({ rom: `${title} (Disc ${disc}).iso`, sha1: String(disc).repeat(40), crc32: "11111111", size: 100 + disc }));
    const body = JSON.parse(request("ps2", title, files)) as object;
    const holding = async (held: number, partIndex = 0) => {
      const host = copies({});
      library.configure({ host, catalogue: new InMemoryCatalogue([gameOf("ps2", title, files)]) });
      library.forgetSourcePlugins();
      library.clearReleaseFilesMemo();
      answering(host, ({ kind, lookup }) => {
        const file = (lookup as { fields?: { file?: string } } | undefined)?.fields?.file;
        if (kind === "indexers") return { indexers: [{ indexerId: `plugin:${PLUGIN}` }] };
        if (kind === "indexer_search") return { candidates: [{ title: withOrigin("Some Tracker", `Set›${file}`), infoHash: HASH, magnet: MAGNET, indexer: "Sources" }] };
        return kind === "release_files" ? { candidates: [{ infoHash: HASH, cached: true, files: files.slice(0, held).map(({ rom, size }, index) => ({ index, path: `Set/${rom}`, size })) }] } : {};
      });
      return bodyOf(await library.dispatch({ method: "POST", path: "/ether/v1/kinds/platform/resolve", body: JSON.stringify({ ...body, partIndex }) }));
    };
    assert.equal((await holding(2)).sources[0]?.label, "ZIP structure");
    const { sources: [second] } = await holding(2, 3);
    assert.deepEqual([second?.release?.file, second?.size], [`Set/${files[1]!.rom}`, 102]);
    assert.equal((await holding(1)).pending, true, "one disc has to be downloaded first");
  });

  it("is published again when the list or the account behind it is another", () => {
    const selection = (...more: [boolean, number | null]) => library.publishedSelection("on:usa", ...more);
    assert.equal(new Set([selection(false, 1), selection(false, 2), selection(true, 1)]).size, 3);
  });

  it("has the updates its list names, once the debrid service holds them", async () => {
    const host = new MemoryHost();
    const update = "Example Quest (USA) (v1.1) (Update).zip";
    answering(host, () => ({ candidates: [{ infoHash: HASH, cached: true, files: [{ index: 0, path: `Set/${update}` }] }] }));
    const step = async () => await library.buildExtrasStep(host, "3ds", "1", async () => [{ id: 7, title: "Example Quest (USA)" }]);
    await hold(host, "3ds", listText(head("3ds"), {}, {}), { sets: [{ path: "Set/", infoHash: HASH, files: 1 }], files: [[0, update, 500]] });
    let outcome = await step();
    for (let n = 0; outcome === "more" && n < 5; n++) outcome = await step();
    assert.equal(outcome, "done");
    assert.deepEqual((await library.extrasOf(host, "3ds", 7)).map(({ name, size, kind }) => [name, size, kind]), [[update, 500, "update"]]);
    const { sources: [source] } = await library.extraSource(host, { item: { id: "game.3ds.7" } }, 0);
    assert.equal(source!.release!.magnet, MAGNET);
    assert.equal(((await library.wireSource(host, source!)) as { label: string }).label.startsWith("Update · Some Tracker via"), true);
  });
});

describe("a source plugin's copy", () => {
  const PART = { rom: "Example Quest (USA).sfc", sha1: "a".repeat(40), alt: [], crc32: "0a1b2c3d", size: 524_288 };
  const offered = async (path: string) => {
    const host = new MemoryHost();
    answering(host, ({ kind }) =>
      kind === "indexers" ? { indexers: [{ indexerId: `plugin:${PLUGIN}` }] } : kind === "indexer_search" ? { candidates: [{ title: PART.rom, indexer: "Some Source", pluginRelease: { plugin: PLUGIN, id: "7.x.0" } }] } : { candidates: [{ files: [{ path, size: PART.size }] }] });
    const [source] = (await library.fromSourcePlugins(host, { platformSlug: "snes", title: "Example Quest (USA)", part: PART }, [], Date.now() + 10_000))!.sources;
    return { source: source!, label: ((await library.wireSource(host, source!)) as { label?: string }).label };
  };

  it("is named by where it came from, and opened by the path its release lists", async () => {
    const { source, label } = await offered(withOrigin("Some Archive", PART.rom));
    assert.deepEqual([source.release!.file, source.sha1s, label], [withOrigin("Some Archive", PART.rom), [PART.sha1], "Some Archive · checksum matched"]);
  });

  it("is not held to a checksum when it was matched by its name", async () => {
    const { source, label } = await offered(withOrigin("Some Archive", PART.rom, true));
    assert.deepEqual([source.sha1s, source.crc32s, label], [undefined, undefined, "Some Archive · matched by name"]);
  });
});

describe("a disc of several from the debrid service", () => {
  it("is held to the catalogue's checksums, matched by name or not", async () => {
    const PART = { rom: "Example Quest (USA) (Disc 1).iso", sha1: "a".repeat(40), alt: [], crc32: "0a1b2c3d", size: 524_288 };
    const path = "Set/Example Quest (USA) (Disc 1).zip";
    for (const byName of [true, false]) {
      library.forgetSourcePlugins();
      library.clearReleaseFilesMemo();
      const host = new MemoryHost();
      answering(host, ({ kind }) =>
        kind === "indexers" ? { indexers: [{ indexerId: `plugin:${PLUGIN}` }] } : kind === "indexer_search" ? { candidates: [{ title: withOrigin("Some Tracker", `${path}/*`, byName).replace(/\//g, "›"), infoHash: HASH }] } : { candidates: [{ infoHash: HASH, cached: true, files: [{ path, size: 400_000 }] }] });
      const copy = (await library.debridCopy(host, { platformSlug: "ps2", title: "Example Quest (USA)", part: PART }, [], Date.now() + 10_000))!;
      assert.deepEqual([copy.release!.file, copy.size, copy.sha1s, copy.crc32s], [path, PART.size, [PART.sha1], [PART.crc32]]);
    }
  });
});

describe("what the health page counts", () => {
  it("is each source's games, and those an account or a debrid service would add", () => {
    const counts = library.countGames(6, [1, 3, 1 << 6, 1 << 7, 1 << 8, 0], ["Some Archive", "Some Tracker"]);
    assert.deepEqual(counts, { listed: 6, playable: 2, login: 1, debrid: 1, locked: 3, by: { "Some Archive": 2, "Some Tracker": 1 } });
    const totals = library.censusTotals({ snes: { ...counts } as never }, ["snes"]);
    const rows = library.sourceRows({ enabled: ["tic80"], ether: null, account: false, refused: false, device: true }, totals, new Set(["tic80"]));
    assert.deepEqual(rows.map((row) => [row.source, row.games]), [["Some Archive", "2"], ["Some Tracker", "1"]]);
  });

  it("follows a maintenance run that fetches the lists after the games are listed", async () => {
    const slug = "vectrex";
    const pinned = PINNED_PLATFORMS.find((platform) => platform.slug === slug)!;
    const softlist = `<softwarelist name="x" description="Test"><software name="beta (USA)"><description>Beta</description><part name="cart"><dataarea name="rom"><rom name="beta.bin" size="1024" crc="22222222" sha1="${"2".repeat(40)}"/></dataarea></part></software></softwarelist>`;
    let text = "";
    let revision = "a";
    const host = new MemoryHost({
      network: { [pinned.url!]: { bytes: utf8Encode(softlist) } },
      respond: (asked) => ((asked as unknown as { file?: string }).file === undefined ? undefined : { status: 200, body: text }),
    });
    answering(host, ({ kind }) =>
      kind === "indexers" ? { indexers: [{ indexerId: `plugin:${PLUGIN}` }] } : kind === "indexer_search" ? { candidates: [{ title: "Lists", pluginRelease: { plugin: PLUGIN, id: "stock.1" } }] } : kind === "debrid" ? { enabled: false } : { candidates: [{ files: [{ path: `${slug}.${revision.repeat(12)}.txt` }] }] });
    await host.kv.put(BUILD_STARTED_KEY, "1");
    const run = async () => await library.maintain(host, { sources: [{ slug, url: pinned.url! }], prebuilt: null, cloneLists: false, budgetMs: 60_000 });
    text = listText(head(slug), {}, {});
    await run();
    const ids = (JSON.parse((await host.kv.get(`publish:v1:${slug}`))!) as { ids: string[] }).ids;
    assert.equal(ids.length, 1);
    const id = ids[0]!.split(/[.:]/).pop()!;
    // The list's bits: with a debrid service, then without one.
    text = listText(head(slug), { [id]: 3 + 1 * 512 }, {});
    await host.kv.delete("stock:v1");
    library.forgetStock();
    const { detail } = await run();
    const counted = (await library.readCensus(host.kv))[slug];
    assert.deepEqual([counted?.listed, counted?.playable, counted?.by], [1, 1, { "Some Archive": 1 }], detail);
    // And while a Build still has platforms to list: the lists come over hours.
    [text, revision] = [listText(head(slug), {}, {}), "b"];
    const buildRun = { startedAt: Date.now() + 3_600_000, aliveUntil: Date.now() + 7_200_000 };
    for (let slice = 0; slice < 2; slice += 1) await library.maintain(host, { sources: [{ slug, url: pinned.url! }], prebuilt: null, cloneLists: false, budgetMs: 60_000, buildRun });
    assert.equal((await library.readCensus(host.kv))[slug]?.playable, 0);
  });
});
