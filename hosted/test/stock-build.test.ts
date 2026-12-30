// What the source plugin tells the library its sources hold (`editions/stock-build.ts`), worked out over a built
// catalogue of one platform and a set index of it.
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { CatalogueBuild } from "../scripts/catalogue-build.ts";
import { handle } from "../src/editions/sources.ts";
import { stockStep } from "../src/editions/stock-build.ts";
import type { StockCensus, StockGame, StockHead } from "../src/editions/stock.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { CollectionIndexer, clearParsedBuckets } from "../src/providers/collections.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Decode, utf8Encode } from "../src/sources/bytes.ts";
import { INGEST_FORMAT } from "../src/sources/ingest.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { clearPrebuiltIndex, prebuiltBase } from "../src/sources/prebuilt.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { asReleased } from "../src/testing/prebuilt-release.ts";

const SLUG = "atari2600";
const BASE = prebuiltBase(INGEST_FORMAT);
const [ALPHA, BETA, GAMMA] = ["a", "b", "c"].map((digit) => digit.repeat(40)) as [string, string, string];
const game = (name: string, sha1: string): string =>
  `<software name="${name.toLowerCase()}"><description>${name} (USA)</description><part name="cart"><dataarea name="rom"><rom name="${name.toLowerCase()}.bin" size="1024" crc="${sha1.slice(0, 8)}" sha1="${sha1}"/></dataarea></part></software>`;
const LIST = `<softwarelist name="x" description="Test List">${game("Alpha", ALPHA)}${game("Beta", BETA)}${game("Gamma", GAMMA)}</softwarelist>`;

describe("what the sources hold", () => {
  let host: MemoryHost;
  let network: Record<string, { bytes: Uint8Array }>;
  const index = async (names: readonly string[], digests: readonly string[] = []) =>
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build(SLUG, [
      { identifier: "example-set", files: [...names.map((name) => ({ name, size: 900 })), ...digests.map((sha1) => ({ name: `${sha1.slice(0, 1)}.bin`, size: 1024, sha1 }))] },
    ] as never);
  const call = async (path: string, query: Record<string, string> = {}) => {
    (globalThis as unknown as { ether: unknown }).ether = host;
    const { status, body } = await handle({ method: "GET", path, query } as never);
    return { status, body: body as unknown as { streams: Array<{ ether: { id: string } }>; files: Array<{ path: string; size: number }>; blobRef: string; url: string } };
  };
  const ask = async () => (await call("/ether/search", { query: "x", category: "1000", lookup: "stock", "lookup.platforms0": `${SLUG},snes` })).body.streams;
  const work = async () => {
    for (let steps = 0; (await stockStep(host, [SLUG, "snes"], Date.now() + 5_000)) !== null; steps++) assert.ok(steps < 20);
  };
  const read = async () => {
    const [release] = await ask();
    const [file] = (await call(`/ether/files/${release!.ether.id}`)).body.files;
    const { blobRef } = (await call(`/ether/open/${release!.ether.id}`, { file: file!.path })).body;
    const [head, ...rows] = utf8Decode(await new BlobStore(host, LIBRARY_KEY).read(blobRef)).split("\n");
    return { path: file!.path, head: JSON.parse(head!) as StockHead, rows: new Map(rows.map((row) => row.split("\t") as [string, string])) };
  };

  // Ether answers a read with the bytes themselves.
  const binary = (_name: string, args: string) => {
    const [ref, range] = JSON.parse(args) as [string, { offset: number; length: number }];
    return (host.cache.read(ref, range) as Uint8Array).slice().buffer;
  };
  before(() => void Object.assign(globalThis, { __ether_host_binary: binary }));
  after(() => void delete (globalThis as { __ether_host_binary?: unknown }).__ether_host_binary);

  beforeEach(async () => {
    clearPrebuiltIndex();
    const target = PINNED_PLATFORMS.find(({ slug }) => slug === SLUG)!;
    network = Object.fromEntries([target.url!, ...(target.also ?? []).map(({ url }) => url)].map((url) => [url, { bytes: utf8Encode(LIST), contentType: "application/xml" }]));
    const catalogue = new CatalogueBuild("2026-12-10T00:00:00Z");
    Object.assign(catalogue.network, network);
    const built = { ...asReleased(BASE, await catalogue.platform(SLUG)) };
    host = new MemoryHost({ network: { ...built, ...asReleased(BASE, catalogue.indexFile()) } });
  });

  it("works out nothing until a library asks", async () => {
    await index(["Alpha (USA).zip"]);
    await work();
    assert.deepEqual(await ask(), []);
  });

  it("tells a game held by checksum from one held by name, and leaves out one it has no copy of", async () => {
    await ask();
    await index(["Beta (USA).zip"], [ALPHA]);
    await work();
    const { path, head, rows } = await read();
    assert.match(path, /^atari2600\.[0-9a-f]{12}\.txt$/);
    assert.deepEqual([head.slug, head.signedIn, head.sources[0]], [SLUG, false, "Internet Archive"]);
    assert.deepEqual(head.from, { copies: "Internet Archive", torrents: "Minerva" });
    assert.deepEqual(JSON.parse(rows.get(`g:${ALPHA}`)!) as StockGame, [1, 1]);
    assert.equal((JSON.parse(rows.get(`g:${BETA}`)!) as StockGame)[0], 2);
    assert.equal(rows.has(`g:${GAMMA}`), false);
    assert.equal(Object.keys(JSON.parse(rows.get("n")!) as StockCensus).length, 2);
  });

  it("answers for each title of a file the catalogue lists under several", async () => {
    await ask();
    await index(["Beta (USA).zip"]);
    await stockStep(host, [SLUG], 0);
    // A software list has no such file, so a slice's rows stand in for the catalogues that do.
    const key = `stock-run:v1:${SLUG}`;
    const run = JSON.parse((await host.kv.get(key))!) as { refs: string[] };
    const slice = [[[2, null], "Beta (USA)"], [[0, null], "Another (USA)"], [[2, null], "Beta"]].map(([answer, title]) => `g:${BETA}\t${JSON.stringify(answer)}\t${title as string}`);
    run.refs = [await new BlobStore(host, LIBRARY_KEY).putText("slice.txt", slice.join("\n"))];
    await host.kv.put(key, JSON.stringify(run));
    await work();
    const { rows } = await read();
    assert.deepEqual([...rows].filter(([row]) => row.startsWith("g:")), [[`g:${BETA}`, "[2,null]"], [`g:${BETA}|Another (USA)`, "[0,null]"]]);
  });

  it("names the same text the same, and another when a copy is found", async () => {
    await ask();
    await index(["Beta (USA).zip"]);
    await work();
    const { path } = await read();
    await index(["Beta (USA).zip"]);
    await work();
    assert.equal((await read()).path, path);
    await index(["Beta (USA).zip", "Gamma (USA).zip"]);
    await work();
    assert.notEqual((await read()).path, path);
  });

  /** Two platforms with their sets read; `other` has fewer games. */
  const two = async () => {
    const other = PINNED_PLATFORMS.find(({ slug }) => slug === "vectrex")!;
    const catalogue = new CatalogueBuild("2026-12-10T00:00:00Z");
    Object.assign(catalogue.network, network, { [other.url!]: { bytes: utf8Encode(LIST.replace(/<software name="alpha[^]*?<\/software>/i, "")), contentType: "application/xml" } });
    const built = { ...asReleased(BASE, await catalogue.platform(SLUG)), ...asReleased(BASE, await catalogue.platform(other.slug)) };
    host = new MemoryHost({ network: { ...built, ...asReleased(BASE, catalogue.indexFile()) } });
    await call("/ether/search", { query: "x", category: "1000", lookup: "stock", "lookup.platforms0": `${SLUG},${other.slug}` });
    await index(["Alpha (USA).zip"]);
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build(other.slug, [{ identifier: "example-set", files: [{ name: "Beta (USA).zip", size: 900 }] }] as never);
    return other;
  };

  it("passes by a platform it cannot work out, and goes on with the next", async () => {
    const other = await two();
    host.respond = ({ url }) => (url.includes(other.slug) ? { status: 404, body: "" } : undefined);
    const failed: string[] = [];
    const settled: string[] = [];
    const step = async () => await stockStep(host, [SLUG, other.slug], Date.now() + 5_000, new Set(), undefined, { failed, settled });
    for (let steps = 0; (await step()) !== null; steps++) assert.ok(steps < 20);
    assert.deepEqual([failed, settled], [[other.slug], [SLUG]]);
    assert.notEqual(await host.kv.get(`stock:v1:${SLUG}`), null);
    host.respond = () => undefined;
    failed.length = 0;
    while ((await step()) !== null);
    assert.notEqual(await host.kv.get(`stock:v1:${other.slug}`), null, "the next run of the job tries it again");
  });

  it("puts a platform games were asked of first, and goes on afterwards with the one it was working out", async () => {
    const other = await two();
    const step = async (first: readonly string[]) => (await stockStep(host, [SLUG, other.slug], 0, new Set(first)))?.split(":")[0];
    assert.equal(await stockStep(host, [SLUG, other.slug], 0, new Set(), 1), null, "both have more games than that");
    assert.equal(await step([]), other.slug, "the one with fewer games");
    const place = await host.kv.get(`stock-run:v1:${other.slug}`);
    assert.equal(await step([SLUG]), SLUG);
    assert.equal(await host.kv.get(`stock-run:v1:${other.slug}`), place);
    assert.equal(await step([]), other.slug);
  });

  describe("when the cache has let go of", () => {
    const blobsOf = async (key: string) => [...((await host.kv.get(key)) ?? "").matchAll(/blob:[0-9a-f]{64}/g)].map(([ref]) => ref);
    beforeEach(async () => {
      await ask();
      await index(["Beta (USA).zip"], [ALPHA]);
    });

    it("a finished text, works it out again", async () => {
      await work();
      for (const ref of await blobsOf(`stock:v1:${SLUG}`)) await host.cache.delete(ref);
      await work();
      assert.equal((await read()).rows.has(`g:${ALPHA}`), true);
    });

    it("the rows of an earlier slice, starts the platform again", async () => {
      await stockStep(host, [SLUG], 0);
      const parts = await blobsOf(`stock-run:v1:${SLUG}`);
      assert.equal(parts.length, 1);
      for (const ref of parts) await host.cache.delete(ref);
      await work();
      assert.equal((await read()).rows.has(`g:${ALPHA}`), true);
    });

    it("a piece of the set index, has the index read again and says nothing of the games meanwhile", async () => {
      const [ref] = await blobsOf(`collections:lookup:v1:${SLUG}`);
      await host.cache.delete(ref!);
      clearParsedBuckets();
      const failed: string[] = [];
      assert.equal(await stockStep(host, [SLUG], Date.now() + 5_000, new Set(), undefined, { failed, settled: [] }), null);
      assert.deepEqual(failed, [SLUG]);
      assert.equal(await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).builtAt(SLUG), null);
      assert.deepEqual(await ask(), []);
    });
  });

  it("downloads a set's file for the library, and only one of a set that a stock names", async () => {
    await host.kv.put("stock-sets:v1", JSON.stringify(["example-set"]));
    host.respond = ({ url }) => (url.endsWith("/example-set/Discs/One%20(USA).chd") ? { status: 200, body: utf8Encode("MComprHD") } : { status: 404, body: "" });
    const id = "copy.example-set/Discs/One (USA).chd";
    const files = async (release: string) => (await call(`/ether/files/${encodeURIComponent(release)}`)).body as unknown as { pending?: boolean; job?: string; files?: Array<{ path: string; size?: number }> };
    const run = async (release: string) => {
      (globalThis as unknown as { ether: unknown }).ether = host;
      return await handle({ method: "POST", path: "/ether/job/prepare-release", body: JSON.stringify({ release }) } as never);
    };
    assert.deepEqual([(await files(id)).pending, (await files(id)).job], [true, "/ether/job/prepare-release"]);
    await run(id);
    assert.deepEqual((await files(id)).files, [{ path: "One (USA).chd", size: 8 }]);
    assert.match((await call(`/ether/open/${encodeURIComponent(id)}`)).body.blobRef, /^blob:/);
    assert.deepEqual((await files("copy.another-set/One.chd")).files, []);
    assert.equal((await call(`/ether/open/${encodeURIComponent("copy.another-set/One.chd")}`)).status, 404);
    assert.deepEqual((await files("copy.example-set/../another-set/One.chd")).files, []);
    await run("copy.example-set/Gone.chd");
    assert.match((await files("copy.example-set/Gone.chd")).files![0]!.path, /^not-had:.+/);
  });
});
