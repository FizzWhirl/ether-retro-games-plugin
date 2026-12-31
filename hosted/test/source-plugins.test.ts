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

  it("offers each copy as a release of its own, and no other region's", async () => {
    const { body } = await call("/ether/search", lookup());
    assert.equal(new Set(body.streams.map(({ ether }) => ether.releaseName)).size, 2, "Ether drops a second release of one name");
    const paths = [];
    for (const { ether } of body.streams) paths.push((await call(`/ether/files/${ether.id}`)).body.files[0]!.path);
    assert.deepEqual(paths.sort(), ["Internet Archive¦Example Quest (USA).7z/*", "Internet Archive¦Example Quest (USA).zip/*"]);
  });

  it("opens a copy at its own address", async () => {
    const { body } = await call("/ether/search", lookup());
    const opened = await Promise.all(body.streams.map(async ({ ether }) => (await call(`/ether/open/${ether.id}`)).body.url));
    assert.ok(opened.includes("https://archive.org/download/set-one/Example%20Quest%20(USA).zip"), opened.join(", "));
    assert.equal((await call("/ether/open/1.gone.0")).status, 404);
  });

  /** The one release that stands for a file no copy of opens as it is, and what its listing answers. */
  const prepared = async (wanted: typeof WANTED) => {
    const { streams } = (await call("/ether/search", lookup(wanted))).body;
    assert.deepEqual(streams.map(({ ether }) => ether.id!.slice(-2)), [".p"]);
    return (await call(`/ether/files/${streams[0]!.ether.id}`)).body as unknown as { pending?: boolean; job?: string; files?: unknown[] };
  };

  it("has a job get a file whose archive is too large to unpack while a device waits", async () => {
    const { pending, job } = await prepared({ ...WANTED, part: { ...PART, size: 700 * 1024 * 1024 } });
    assert.deepEqual([pending, job], [true, "/ether/job/prepare-release"]);
  });

  it("has a job get a file of a set, which is copied and not opened", async () => {
    assert.equal((await prepared({ ...WANTED, set: [PART.rom, "Other.sfc"] } as typeof WANTED)).pending, true);
  });

  it("hands over the file its job got", async () => {
    const large = { ...WANTED, part: { ...PART, size: 700 * 1024 * 1024 } };
    const blob = host.putBlob(new Uint8Array([1, 2, 3]));
    await rememberVerified(host.kv, PART.sha1, { blob, size: 3, at: new Date().toISOString() });
    const { streams } = (await call("/ether/search", lookup(large))).body;
    const [id] = streams.map(({ ether }) => ether.id);
    assert.deepEqual((await call(`/ether/files/${id}`)).body.files, [{ path: `Internet Archive¦${PART.rom}`, size: 3 }]);
    assert.deepEqual((await call(`/ether/open/${id}`)).body, { blobRef: blob });
  });

  it("has a job sign in for a copy only signed-in users can download", async () => {
    const { body } = await call("/ether/search", lookup());
    const one = body.streams.find(({ ether }) => ether.lazy === true)!.ether.id;
    assert.equal(((await call(`/ether/open/${one}`)).body as { pending?: boolean }).pending, undefined);
    await host.kv.put(RESTRICTED_KEY, JSON.stringify(["set-one", "set-two"]));
    const listed = (await call(`/ether/files/${one}`)).body as { pending?: boolean; job?: string };
    assert.deepEqual([listed.pending, listed.job], [true, "/ether/job/prepare-release"]);
    assert.equal((await call(`/ether/open/${one}`)).status, 404, "an archive cannot become the file it holds");
  });

  it("has a job get the file when a copy is asked for again too soon to have been opened well", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const { body } = await call("/ether/search", lookup());
    const id = body.streams[0]!.ether.id;
    const open = async () => (await call(`/ether/open/${id}`)).status;
    const listed = async () => (await call(`/ether/files/${id}`)).body as unknown as { pending?: boolean; files?: unknown[] };
    assert.equal(await open(), 200);
    t.mock.timers.tick(2_000);
    assert.equal(await open(), 200, "the same download going on");
    assert.equal((await listed()).files?.length, 1);
    t.mock.timers.tick(31_000);
    assert.equal((await listed()).pending, true, "the client waits rather than being told there is no copy");
    assert.equal(await open(), 404);
    t.mock.timers.tick(5 * 60_000);
    assert.equal((await listed()).files?.length, 1, "long enough after to be another download");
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
    assert.deepEqual(body.streams.map(({ ether }) => ether.id!.slice(-2)), [".p"]);
  });

  it("answers any other search with nothing, and never searches the owner's indexers itself", async () => {
    const asked: Query[] = [];
    (host as unknown as { sources: unknown }).sources = { resolve: (query: Query) => (asked.push(query), {}) };
    assert.deepEqual((await call("/ether/search", { query: "example quest", category: "1000" })).body, { streams: [] });
    await call("/ether/search", lookup());
    assert.deepEqual(asked.filter(({ kind }) => kind === "indexer_search"), []);
  });

  it("reads the platforms the library lists before the others", async () => {
    host.respond = ({ url }) => (/advancedsearch/.test(url) ? { status: 200, body: '{"response":{"numFound":0,"docs":[]}}' } : { status: 404, body: "" });
    await call("/ether/search", { query: "x", category: "1000", lookup: "stock", "lookup.platforms0": "zxs" });
    const { body } = await handle({ method: "POST", path: "/ether/job/index", body: "{}" } as never);
    assert.match((body as unknown as { progress: string }).progress, /^Platform 1 of \d+, zxs:/);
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

  it("has a job look up a PlayStation Store game", async () => {
    assert.equal((await prepared({ ...WANTED, platformSlug: "ps3", part: { ...PART, rom: "Example Quest.pkg" } })).pending, true);
  });

  it("deletes the copies it offered once they are a week old", async () => {
    await call("/ether/search", lookup());
    await host.kv.put("offers:v2:1.old", "{}");
    // Every platform read lately, so the job has only the tidying left.
    const { ingestable } = await import("../src/routes/jobs.ts");
    const blobs = new BlobStore(host, LIBRARY_KEY);
    for (const { slug } of ingestable()) if (slug !== "snes") await new CollectionIndexer(host.kv, { blobs }).build(slug, []);
    let body: { done?: boolean };
    let steps = 0;
    do body = (await call("/ether/job/index")).body as never; while (body.done !== true && ++steps < 200);
    const kept = await host.kv.list("offers:v2:");
    assert.ok(kept.length === 1 && !kept.includes("offers:v2:1.old"), kept.join(", "));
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

  it("says on the Marketplace what downloads by itself", () => {
    const { description } = manifestOf("marketplace");
    for (const said of [/TIC-80 games download by themselves/, /source plugin, installed from its own page and not part of the Marketplace/]) assert.match(description, said);
  });

  it("gives the source plugin an id of its own", () => {
    assert.equal(manifestOf("sources").id, `${full.id}-sources`);
  });
});
