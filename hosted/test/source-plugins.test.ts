// A game found by one plugin and downloaded from another (ADR-0128): what the source plugin answers
// (`editions/sources.ts`), and what the Marketplace edition makes of it (`intake/source-plugins.ts`).

import { RESTRICTED_KEY } from "../src/sources/restricted.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

import { askOf, handle } from "../src/editions/sources.ts";
import { placeIn } from "../src/editions/stock.ts";
import { askAhead, fetchFromSourcePlugins, forgetSourcePlugins, fromSourcePlugins, lookupFields, memberOf, noteOffer, StillPreparing, wantedNow } from "../src/intake/source-plugins.ts";
import { rememberVerified, type Part } from "../src/intake/resolve.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { CollectionIndexer } from "../src/providers/collections.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const PART = { rom: "Example Quest (USA).sfc", sha1: "a".repeat(40), alt: ["b".repeat(40)], crc32: "0a1b2c3d", size: 524_288 } as Part;
const WANTED = { platformSlug: "snes", title: "Example Quest (USA)", part: PART };

type Query = Record<string, unknown>;

/** A host whose `sources.resolve` is `answer`, noting what it was asked. */
function searching(answer: (query: Query) => unknown, indexers = [{ indexerId: "torznab:1" }, { indexerId: "plugin:other.sources" }]): { host: MemoryHost; asked: Query[] } {
  const host = new MemoryHost();
  const asked: Query[] = [];
  (host as unknown as { sources: unknown }).sources = { resolve: (query: Query) => (asked.push(query), query.kind === "indexers" ? { indexers } : answer(query)) };
  return { host, asked };
}

describe("the library's question to source plugins", () => {
  beforeEach(forgetSourcePlugins);

  const LAZY = { title: PART.rom, indexer: "Some Source", pluginRelease: { plugin: "other.sources", id: "7.x.0" } };

  it("carries the file's checksums, and the source plugin reads the same file back", () => {
    const fields = lookupFields(WANTED);
    assert.equal(fields.check, `524288:0a1b2c3d:${"a".repeat(40)},${"b".repeat(40)}`);
    assert.deepEqual(askOf((key) => fields[key.replace("lookup.", "")] ?? ""), { platform: "snes", title: WANTED.title, part: PART });
  });

  it("offers a source plugin's copy with the catalogue's checksums, so that Ether refuses another file", async () => {
    const { host } = searching(({ kind }) => (kind === "indexer_search" ? { candidates: [LAZY], indexers: [] } : { candidates: [{ files: [{ path: "Example Quest (USA).zip/*" }] }] }));
    const answer = await fromSourcePlugins(host, WANTED, [], Date.now() + 10_000);
    const [source] = answer!.sources;
    assert.deepEqual(source!.sha1s, [PART.sha1, "b".repeat(40)]);
    assert.equal(source!.release!.file, "Example Quest (USA).zip");
    assert.deepEqual(source!.container, { format: "zip", volumes: [], memberIndex: 0 });
  });

  it("passes by a copy that cannot be listed and offers the next", async () => {
    const { host } = searching((query) => {
      if (query.kind === "indexer_search") return { candidates: [LAZY, { ...LAZY, pluginRelease: { plugin: "other.sources", id: "7.x.1" } }], indexers: [] };
      if ((query.candidate as typeof LAZY).pluginRelease.id === "7.x.0") throw new Error("the plugin did not answer");
      return { candidates: [{ files: [{ path: "Example Quest (USA).sfc" }] }] };
    });
    const answer = await fromSourcePlugins(host, WANTED, [], Date.now() + 10_000);
    assert.deepEqual(answer!.sources.map(({ id }) => id), ["plugin:7.x.1"]);
  });

  it("asks the source plugins alone: the owner's indexers match a name, and would crowd them out", async () => {
    const { host, asked } = searching(({ kind }) => {
      if (kind !== "indexer_search") return { candidates: [{ files: [{ path: PART.rom }] }] };
      return { candidates: [...Array.from({ length: 9 }, (_, at) => ({ title: `Example Quest ${at}`, infoHash: String(at).repeat(40) })), LAZY] };
    });
    const answer = await fromSourcePlugins(host, WANTED, [], Date.now() + 10_000);
    assert.equal(answer!.sources.length, 1);
    assert.deepEqual(asked.find(({ kind }) => kind === "indexer_search")!.onlyIndexers, ["plugin:other.sources"]);
  });

  it("searches nothing with no source plugin, or with the only one left out in the settings", async () => {
    const none = searching(() => ({}), [{ indexerId: "torznab:1" }]);
    const leftOut = searching(() => ({}));
    await fromSourcePlugins(none.host, WANTED, [], Date.now() + 10_000);
    forgetSourcePlugins();
    await fromSourcePlugins(leftOut.host, WANTED, ["plugin:other.sources"], Date.now() + 10_000);
    assert.deepEqual([...none.asked, ...leftOut.asked].map(({ kind }) => kind), ["indexers", "indexers"]);
  });

  it("names every file of a set, so the source plugin can tell which copy holds them all", () => {
    const set = Array.from({ length: 30 }, (_, at) => `Example Disc (USA) (Track ${at + 1}).bin`);
    const fields = lookupFields({ ...WANTED, set });
    assert.ok(Object.keys(fields).length <= 8, "Ether takes eight fields");
    assert.ok(Object.values(fields).every((field) => field.length <= 256));
    assert.deepEqual(askOf((key) => fields[key.replace("lookup.", "")] ?? "")!.set, set);
  });

  it("waits for a source plugin that is getting the file, and says so to a play", async () => {
    const { host } = searching(({ kind }) => (kind === "indexer_search" ? { candidates: [LAZY] } : { started: true }));
    const answer = await fromSourcePlugins(host, WANTED, [], Date.now() + 10_000);
    assert.deepEqual([answer!.sources, answer!.pending], [[], { platformSlug: "snes" }]);
    await assert.rejects(fetchFromSourcePlugins(host, WANTED, [], Infinity), StillPreparing);
  });

  it("waits as well while Ether has no place for the source plugin's job", async () => {
    for (const fault of [{ code: "unavailable", message: "plugins: host service unavailable" }, { code: "jobs_busy", message: "Four playback preparation jobs are already running; wait for one to finish." }]) {
      const { host } = searching(({ kind }) => {
        if (kind === "indexer_search") return { candidates: [LAZY] };
        throw new Error(`__ETHER_FAULT__${JSON.stringify(fault)}`);
      });
      assert.notEqual((await fromSourcePlugins(host, WANTED, [], Date.now() + 10_000))!.pending, undefined);
      await assert.rejects(fetchFromSourcePlugins(host, WANTED, [], Infinity), StillPreparing);
    }
  });

  it("keeps a set's file only when its checksum is the catalogue's", async () => {
    const { host } = searching(({ kind }) => (kind === "indexer_search" ? { candidates: [LAZY] } : { candidates: [{ files: [{ path: PART.rom, size: PART.size }] }] }));
    let sha1 = "c".repeat(40);
    (host.http as unknown as { fetchToCache: unknown }).fetchToCache = async () => ({ blob: "blob:x", size: PART.size, sha1, crc32: "", md5: "" });
    assert.deepEqual(await fetchFromSourcePlugins(host, WANTED, [], Infinity), { reason: "A source plugin's copy has another checksum" });
    sha1 = PART.alt![0]!;
    assert.deepEqual(await fetchFromSourcePlugins(host, WANTED, [], Infinity), { blob: "blob:x", size: PART.size, from: "Some Source" });
    assert.deepEqual(await fetchFromSourcePlugins(host, WANTED, [], 1_000), { reason: "The copy is above your download limit" });
  });

  it("starts on a set's next two files while one is waited for, once", async () => {
    const { host, asked } = searching(({ kind }) => (kind === "indexer_search" ? { candidates: [LAZY] } : { started: true }));
    const next = [1, 2, 3].map((track) => ({ ...PART, rom: `Track ${track}.bin`, sha1: String(track).repeat(40) }) as Part);
    for (let times = 0; times < 2; times++) await askAhead(host, { platformSlug: "psx", title: "Example", set: next.map(({ rom }) => rom) }, next, []);
    assert.equal(asked.filter(({ kind }) => kind === "release_files").length, 2);
  });

  it("asks for the file itself when the copies offered a moment ago did not open", async () => {
    const { host } = searching(() => ({}));
    assert.equal((await wantedNow(host, WANTED)).set, undefined);
    await noteOffer(host, WANTED);
    assert.deepEqual((await wantedNow(host, WANTED)).set, [PART.rom]);
  });

  it("asks again at once when a source plugin had not answered yet", async () => {
    const late = { indexerId: "plugin:other.sources" };
    for (const answer of [{ pending: [late] }, { indexers: [{ ...late, status: "timed_out" }] }, { indexers: [{ ...late, status: "error" }] }]) {
      forgetSourcePlugins();
      const { host, asked } = searching(({ kind }) => (kind === "indexer_search" ? { candidates: [], ...answer } : {}));
      for (let at = 0; at < 2; at++) assert.equal((await fromSourcePlugins(host, WANTED, [], Date.now() + 10_000))!.unanswered, true);
      assert.equal(asked.filter(({ kind }) => kind === "indexer_search").length, 2);
    }
  });

  it("streams a large plain file, and has an archive's member read whole", async () => {
    const limitOf = async (path: string) => {
      forgetSourcePlugins();
      const { host } = searching(({ kind }) => (kind === "indexer_search" ? { candidates: [LAZY] } : { candidates: [{ files: [{ path }] }] }));
      return (await fromSourcePlugins(host, WANTED, [], Date.now() + 10_000))!.sources[0]!.maxBytes;
    };
    assert.equal(await limitOf("Game.iso"), 16 * 1024 * 1024);
    assert.equal(await limitOf("Game.zip/*"), 128 * 1024 * 1024);
  });

  it("says it has no answer yet when there is no time left to look", async () => {
    const { host, asked } = searching(() => ({ candidates: [LAZY] }));
    assert.equal((await fromSourcePlugins(host, WANTED, [], Date.now() + 500))!.unanswered, true);
    assert.equal(asked.length, 0);
  });

  it("does not search again at once for a file nothing was found for", async () => {
    const { host, asked } = searching(() => ({ candidates: [], indexers: [] }));
    for (let at = 0; at < 5; at++) assert.equal(await fromSourcePlugins(host, WANTED, [], Date.now() + 10_000), null);
    assert.equal(asked.filter(({ kind }) => kind === "indexer_search").length, 1);
  });

  it("asks nothing of a file the catalogue has no checksum of: nothing could prove the copy", async () => {
    const { host, asked } = searching(() => ({ candidates: [LAZY] }));
    assert.equal(await fromSourcePlugins(host, { ...WANTED, part: { ...PART, sha1: "", alt: [], crc32: "" } as Part }, [], Date.now() + 10_000), null);
    assert.equal(asked.length, 0);
  });

  it("reads an archive's member from the path a copy is listed by", () => {
    assert.deepEqual(memberOf("Game.7z/Game.a26"), { file: "Game.7z", container: { format: "7z", volumes: [], member: "Game.a26" } });
    assert.deepEqual(memberOf("Pack.zip/Folder/Game.gb"), { file: "Pack.zip", container: { format: "zip", volumes: [], member: "Folder/Game.gb" } });
    assert.deepEqual(memberOf("Game (USA).sfc"), { file: "Game (USA).sfc" });
  });
});

describe("the source plugin", () => {
  let host: MemoryHost;
  // Ether answers a read with the bytes themselves.
  const binary = (_name: string, args: string) => {
    const [ref, range] = JSON.parse(args) as [string, { offset: number; length: number }];
    return (host.cache.read(ref, range) as Uint8Array).slice().buffer;
  };
  before(() => void Object.assign(globalThis, { __ether_host_binary: binary }));
  after(() => void delete (globalThis as { __ether_host_binary?: unknown }).__ether_host_binary);
  const call = async (path: string, query: Record<string, string> = {}) => {
    (globalThis as unknown as { ether: unknown }).ether = host;
    const { status, body } = await handle({ method: "GET", path, query } as never);
    return { status, body: body as unknown as { streams: Array<{ infoHash?: string; ether: { id?: string; lazy?: boolean; releaseName: string } }>; files: Array<{ path: string; size?: number }>; url: string } };
  };
  const lookup = (wanted = WANTED) => ({ query: "x", category: "1000", lookup: "rom", ...Object.fromEntries(Object.entries(lookupFields(wanted)).map(([key, value]) => [`lookup.${key}`, value])) });

  beforeEach(async () => {
    host = new MemoryHost();
    const blobs = new BlobStore(host, LIBRARY_KEY);
    await new CollectionIndexer(host.kv, { blobs }).build("snes", [
      { identifier: "set-one", files: [{ name: "Example Quest (USA).zip", size: 300_000 }, { name: "Example Quest (Japan).zip", size: 300_000 }] },
      { identifier: "set-two", files: [{ name: "Example Quest (USA).7z", size: 200_000 }] },
    ] as never);
  });

  /** The places a search names, as `<how> <set>/<path>`, and whether a job is offered beside them. */
  const placesFor = async (wanted: typeof WANTED) => {
    const { streams } = (await call("/ether/search", lookup(wanted))).body;
    assert.equal(new Set(streams.map(({ ether }) => ether.releaseName)).size, streams.length, "Ether drops a second release of one name");
    const places = streams.flatMap(({ ether }) => placeIn(ether.id ?? "", 1) ?? []);
    return { places: places.map(({ how, identifier, name, closed }) => `${how}${closed ? "-" : ""} ${identifier}/${name}`), job: streams.length > places.length };
  };

  it("names each place the Internet Archive keeps the game, no other region's, and a job after them", async () => {
    assert.deepEqual(await placesFor(WANTED), { places: ["a set-two/Example Quest (USA).7z", "a set-one/Example Quest (USA).zip"], job: true });
    assert.equal((await call("/ether/open/1.gone")).status, 404);
  });

  it("names places for a file too large to unpack while a device waits, and for one of a set", async () => {
    assert.equal((await placesFor({ ...WANTED, part: { ...PART, size: 700 * 1024 * 1024 } })).places.length, 2);
    assert.equal((await placesFor({ ...WANTED, set: [PART.rom, "Other.sfc"] } as typeof WANTED)).places.length, 2);
  });

  it("names a members' place only to a library with an account", async () => {
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["set-one"]));
    assert.deepEqual((await placesFor(WANTED)).places, ["a set-two/Example Quest (USA).7z"]);
    const stock = { query: "x", category: "1000", lookup: "stock", "lookup.platforms0": "snes" };
    await call("/ether/search", { ...stock, "lookup.account": "a-key" });
    assert.ok((await placesFor(WANTED)).places.includes("a- set-one/Example Quest (USA).zip"));
    await call("/ether/search", stock);
    assert.equal((await placesFor(WANTED)).places.length, 1);
  });

  it("names a file kept as it is and a pack's member by their checksums, before any archive", async () => {
    const blobs = new BlobStore(host, LIBRARY_KEY);
    await new CollectionIndexer(host.kv, { blobs }).build("snes", [
      { identifier: "set-one", files: [{ name: "Example Quest (USA).zip", size: 300_000 }, { name: `USA/${PART.rom}`, size: PART.size, sha1: PART.sha1 }] },
    ] as never);
    assert.deepEqual((await placesFor(WANTED)).places, [`f set-one/USA/${PART.rom}`, "a set-one/Example Quest (USA).zip"]);
  });

  /** The one release that stands for a file no copy of opens as it is, and what its listing answers. */
  const prepared = async (wanted: typeof WANTED) => {
    const { streams } = (await call("/ether/search", lookup(wanted))).body;
    assert.equal(streams.length, 1);
    return (await call(`/ether/files/${streams[0]!.ether.id}`)).body as unknown as { pending?: boolean; job?: string; files?: unknown[] };
  };

  it("hands over the file its job got", async () => {
    const large = { ...WANTED, part: { ...PART, size: 700 * 1024 * 1024 } };
    const blob = host.putBlob(new Uint8Array([1, 2, 3]));
    await rememberVerified(host.kv, PART.sha1, { blob, size: 3, at: new Date().toISOString() });
    const { streams } = (await call("/ether/search", lookup(large))).body;
    assert.equal(streams.length, 1);
    const [id] = streams.map(({ ether }) => ether.id);
    assert.deepEqual((await call(`/ether/files/${id}`)).body.files, [{ path: `Internet Archive¦${PART.rom}`, size: 3 }]);
    assert.deepEqual((await call(`/ether/open/${id}`)).body, { blobRef: blob });
  });

  it("lists the BIOS files with their checksums, and opens one at its address", async () => {
    const list = (await call("/ether/search", { query: "BIOS files", category: "1000", lookup: "bios", "lookup.list": "all" })).body.streams;
    const rows = (await call(`/ether/files/${list[0]!.ether.id}`)).body.files.map(({ path }) => path.split("|"));
    assert.ok(rows.length > 100 && rows.every((row) => row.length === 5 && /^[0-9a-f]{40}$/i.test(row[4]!)));
    const [one] = (await call("/ether/search", { query: "BIOS files", category: "1000", lookup: "bios", "lookup.file": rows[0]![4]! })).body.streams;
    assert.equal((await call(`/ether/files/${one!.ether.id}`)).body.files[0]!.path, rows[0]![1]);
    assert.match((await call(`/ether/open/${one!.ether.id}`)).body.url, /^https:/);
  });

  it("offers no base game for a translation of it", async () => {
    const { body } = await call("/ether/search", lookup({ ...WANTED, part: { ...PART, rom: "Example Quest (Japan) [T-En by Someone v1.0].sfc", kind: "translation" }, title: "Example Quest (Japan) [T-En by Someone v1.0]" }));
    // Its job applies the patch.
    assert.deepEqual(body.streams.map(({ ether }) => placeIn(ether.id!, 1)), [null]);
  });

  it("answers any other search with nothing, and never searches the owner's indexers itself", async () => {
    const asked: Query[] = [];
    (host as unknown as { sources: unknown }).sources = { resolve: (query: Query) => (asked.push(query), {}) };
    assert.deepEqual((await call("/ether/search", { query: "example quest", category: "1000" })).body, { streams: [] });
    await call("/ether/search", lookup());
    assert.deepEqual(asked.filter(({ kind }) => kind === "indexer_search"), []);
  });

  it("goes on past platforms it cannot read, and says how many are left", async () => {
    // Only the platform read before is up to date; every other one's sets are refused.
    host.respond = () => ({ status: 403, body: "" });
    const run = async (continuation?: unknown) => {
      (globalThis as unknown as { ether: unknown }).ether = host;
      return (await handle({ method: "POST", path: "/ether/job/index", body: JSON.stringify({ continuation }) } as never)).body as unknown as { done?: boolean; progress: string; continuation?: { failed: string[] } };
    };
    let step = await run();
    for (let steps = 0; step.done !== true && steps < 200; steps++) step = await run(step.continuation);
    assert.match(step.progress, /^Could not read \d+ of \d+ platforms\./);
  });

  it("reads the platforms the library lists before the others", async () => {
    host.respond = ({ url }) => (/advancedsearch/.test(url) ? { status: 200, body: '{"response":{"numFound":0,"docs":[]}}' } : { status: 404, body: "" });
    await call("/ether/search", { query: "x", category: "1000", lookup: "stock", "lookup.platforms0": "zxs" });
    const { body } = await handle({ method: "POST", path: "/ether/job/index", body: "{}" } as never);
    assert.match((body as unknown as { progress: string }).progress, /^Platform 1 of \d+, zxs:/);
  });

  it("reads a platform once when only the library has an account", async () => {
    host.respond = ({ url }) => /advancedsearch/.test(url) ? { status: 200, body: '{"response":{"numFound":0,"docs":[]}}' } : /metadata/.test(url) ? { status: 200, body: '{"files":[{"name":"x.txt","size":"1"}],"metadata":{}}' } : { status: 404, body: "" };
    const { ingestable } = await import("../src/routes/jobs.ts");
    const blobs = new BlobStore(host, LIBRARY_KEY);
    for (const { slug } of ingestable()) if (slug !== "acpc") await new CollectionIndexer(host.kv, { blobs }).build(slug, []);
    await call("/ether/search", { query: "x", category: "1000", lookup: "stock", "lookup.platforms0": "acpc", "lookup.account": "a-key" });
    let step: { done?: boolean; continuation?: unknown } = {};
    let steps = 0;
    do step = (await handle({ method: "POST", path: "/ether/job/index", body: JSON.stringify({ continuation: step.continuation }) } as never)).body as never; while (step.done !== true && ++steps < 12);
    assert.equal(step.done, true);
  });

  it("has a job look up a PlayStation Store game", async () => {
    assert.equal((await prepared({ ...WANTED, platformSlug: "ps3", part: { ...PART, rom: "Example Quest.pkg" } })).pending, true);
  });

  it("forgets the files it was asked for once a week has passed", async () => {
    await call("/ether/search", lookup());
    await host.kv.put("asked:v1:1.old", "{}");
    // Every platform read lately, so the job has only the tidying left.
    const { ingestable } = await import("../src/routes/jobs.ts");
    const blobs = new BlobStore(host, LIBRARY_KEY);
    for (const { slug } of ingestable()) if (slug !== "snes") await new CollectionIndexer(host.kv, { blobs }).build(slug, []);
    let body: { done?: boolean };
    let steps = 0;
    do body = (await call("/ether/job/index")).body as never; while (body.done !== true && ++steps < 200);
    const kept = await host.kv.list("asked:v1:");
    assert.ok(kept.length === 1 && !kept.includes("asked:v1:1.old"), kept.join(", "));
  });
});

describe("the editions' packages", () => {
  const root = resolve(import.meta.dirname, "..", "..");
  const manifestOf = (edition: string) => {
    const stage = mkdtempSync(join(tmpdir(), "edition-"));
    execFileSync("node", ["scripts/edition-metadata.mjs", edition, stage], { cwd: root });
    return JSON.parse(readFileSync(join(stage, "manifest.json"), "utf8")) as { id: string; version: string; description: string };
  };
  const full = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { id: string; version: string };

  it("keeps the Marketplace version below the full plugin's, which Ether would otherwise replace with it", () => {
    const { id, version } = manifestOf("marketplace");
    assert.equal(id, full.id);
    assert.match(version, /^0\./);
    assert.equal(version.slice(2), full.version.slice(2));
  });

  it("says on the Marketplace where games are looked for", () => {
    const { description } = manifestOf("marketplace");
    for (const said of [/looked up by title on the Internet Archive/, /checked by checksum where there is one to compare/, /your own archive\.org account/]) assert.match(description, said);
  });

  it("gives the source plugin an id of its own", () => {
    assert.equal(manifestOf("sources").id, `${full.id}-sources`);
  });
});
