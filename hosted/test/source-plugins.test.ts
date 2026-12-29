// A game found by one plugin and downloaded from another (ADR-0128): what the source plugin answers
// (`editions/sources.ts`), and what the Marketplace edition makes of it (`intake/source-plugins.ts`).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, it } from "node:test";

import { askOf, handle } from "../src/editions/sources.ts";
import { forgetSourcePlugins, fromSourcePlugins, lookupFields, memberOf } from "../src/intake/source-plugins.ts";
import type { Part } from "../src/intake/resolve.ts";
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

  it("asks again at once when a source plugin had not answered yet", async () => {
    const { host, asked } = searching(({ kind }) => (kind === "indexer_search" ? { candidates: [], pending: [{ indexerId: "plugin:other.sources" }] } : {}));
    for (let at = 0; at < 2; at++) assert.equal(await fromSourcePlugins(host, WANTED, [], Date.now() + 10_000), null);
    assert.equal(asked.filter(({ kind }) => kind === "indexer_search").length, 2);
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
    assert.deepEqual(paths.sort(), ["Example Quest (USA).7z/*", "Example Quest (USA).zip/*"]);
  });

  it("opens a copy at its own address", async () => {
    const { body } = await call("/ether/search", lookup());
    const opened = await Promise.all(body.streams.map(async ({ ether }) => (await call(`/ether/open/${ether.id}`)).body.url));
    assert.ok(opened.includes("https://archive.org/download/set-one/Example%20Quest%20(USA).zip"), opened.join(", "));
    assert.equal((await call("/ether/open/1.gone.0")).status, 404);
  });

  it("offers no archive of a file too large to unpack while a device waits", async () => {
    const { body } = await call("/ether/search", lookup({ ...WANTED, part: { ...PART, size: 700 * 1024 * 1024 } }));
    assert.deepEqual(body.streams, []);
  });

  it("offers no base game for a translation of it", async () => {
    const { body } = await call("/ether/search", lookup({ ...WANTED, part: { ...PART, rom: "Example Quest (Japan) [T-En by Someone v1.0].sfc", kind: "translation" }, title: "Example Quest (Japan) [T-En by Someone v1.0]" }));
    assert.deepEqual(body.streams, []);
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

  it("offers no PlayStation Store game, whose licence file it cannot hand over", async () => {
    const { body } = await call("/ether/search", lookup({ ...WANTED, platformSlug: "ps3", part: { ...PART, rom: "Example Quest.pkg" } }));
    assert.deepEqual(body.streams, []);
  });

  it("deletes the copies it offered once they are a week old", async () => {
    await call("/ether/search", lookup());
    await host.kv.put("offers:v1:1.old", "[]");
    // Every platform read lately, so the job has only the tidying left.
    const { ingestable } = await import("../src/routes/jobs.ts");
    const blobs = new BlobStore(host, LIBRARY_KEY);
    for (const { slug } of ingestable()) if (slug !== "snes") await new CollectionIndexer(host.kv, { blobs }).build(slug, []);
    let body: { done?: boolean };
    let steps = 0;
    do body = (await call("/ether/job/index")).body as never; while (body.done !== true && ++steps < 200);
    const kept = await host.kv.list("offers:v1:");
    assert.ok(kept.length === 1 && !kept.includes("offers:v1:1.old"), kept.join(", "));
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

  it("says on the Marketplace what downloads by itself and what comes later", () => {
    const { description } = manifestOf("marketplace");
    for (const said of [/TIC-80 games download by themselves/, /source plugin, installed from its own page and not part of the Marketplace/, /come later/]) assert.match(description, said);
  });

  it("gives the source plugin an id of its own", () => {
    assert.equal(manifestOf("sources").id, `${full.id}-sources`);
  });
});
