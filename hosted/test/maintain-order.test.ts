// What a maintenance slice does first while there is a catalogue to put up, and what one platform's
// trouble may not hold up: set indexes behind a failing one, the health page's count behind publishing,
// and the check of a platform taken from the built catalogue.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { BUILD_STARTED_KEY, claimPlatform, indexClaim } from "../src/intake/build-run.ts";
import { CENSUS_RUN_KEY, readCensus, resetCensusCache } from "../src/intake/health-census.ts";
import { checkedKey, INDEX_FIRST_KEY, maintain, type MaintainOptions } from "../src/intake/maintain.ts";
import { publishKey } from "../src/intake/publish.ts";
import { ingestable } from "../src/routes/jobs.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { clearPrebuiltIndex, prebuiltBase, prebuiltIndexName } from "../src/sources/prebuilt.ts";
import { INGEST_FORMAT, Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { CLONE_LIST_SOURCE, CLONE_LISTS, cloneListKey, cloneListUrl } from "../src/sources/clonelists.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { fingerprintKey } from "../src/sources/refresh.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { asReleased } from "../src/testing/prebuilt-release.ts";
import { CatalogueBuild } from "../scripts/catalogue-build.ts";
import { CollectionIndexer } from "../src/providers/collections.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";

function pinned(slug: string): { slug: string; url: string } {
  const source = PINNED_PLATFORMS.find((platform) => platform.slug === slug)!;
  return { slug, url: source.url! };
}
const FIRST = pinned("atari2600");
const SECOND = pinned("vectrex");

const softlist = (name: string, digit: string): string => `<softwarelist name="x" description="Test">
<software name="${name} (USA)"><description>${name}</description><part name="cart"><dataarea name="rom">
<rom name="${name}.bin" size="1024" crc="${digit.repeat(8)}" sha1="${digit.repeat(40)}"/>
</dataarea></part></software></softwarelist>`;

/** A host serving both platforms, whose set search answers 503 for a query that matches `failing`. */
function hostWith(options: { failing?: RegExp; network?: Record<string, { bytes: Uint8Array }>; etag?: (url: string) => string } = {}) {
  const host = new MemoryHost({
    network: {
      [FIRST.url]: { bytes: utf8Encode(softlist("Alpha", "1")) },
      [SECOND.url]: { bytes: utf8Encode(softlist("Beta", "2")) },
      ...options.network,
    },
  });
  void host.kv.put(BUILD_STARTED_KEY, "1");
  const fetch = host.http.fetch.bind(host.http);
  host.http.fetch = (request) => {
    if ((request.method ?? "GET").toUpperCase() === "HEAD") return { status: 200, headers: { etag: options.etag?.(request.url) ?? `"${request.url}"` }, body: "" };
    if (request.url.startsWith("https://archive.org/advancedsearch")) {
      if (options.failing?.test(decodeURIComponent(request.url)) === true) return { status: 503, headers: {}, body: "busy" };
      return { status: 200, headers: {}, body: '{"response":{"docs":[]}}' };
    }
    return fetch(request);
  };
  return host;
}

const indexed = async (host: MemoryHost, slug: string): Promise<boolean> =>
  (await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).builtAt(slug)) !== null;

const OPTIONS: MaintainOptions = { sources: [FIRST, SECOND], prebuilt: null, cloneLists: false, budgetMs: 60_000 };

beforeEach(() => {
  resetCensusCache();
  clearPrebuiltIndex();
});

describe("a set index that cannot be built", () => {
  it("waits an hour, and the other platforms' indexes are built meanwhile", async () => {
    const host = hostWith({ failing: /2600/ });
    let t = Date.now();
    const slices: string[] = [];
    for (let n = 0; n < 3; n += 1) {
      slices.push((await maintain(host, { ...OPTIONS, now: () => t })).detail);
      t += 15 * 60_000;
    }
    assert.equal(await indexed(host, SECOND.slug), true, slices.join("\n"));
    assert.equal(slices.filter((detail) => /index build failed/.test(detail)).length, 1, "tried once in the hour");
    t += 60 * 60_000;
    assert.match((await maintain(host, { ...OPTIONS, now: () => t })).detail, /index build failed/, "and again after it");
  });

  it("nor do more of them than an hour has slices", async () => {
    const failing = PINNED_PLATFORMS.filter((platform) => platform.url?.endsWith(".xml") === true && platform.slug !== SECOND.slug).slice(0, 6).map((platform) => pinned(platform.slug));
    const host = hostWith({
      failing: /^(?!.*vectrex)/i,
      network: Object.fromEntries(failing.map((source, n) => [source.url, { bytes: utf8Encode(softlist(`Game ${n}`, String(n + 3))) }])),
    });
    let t = Date.now();
    for (let n = 0; n < 6; n += 1) {
      await maintain(host, { ...OPTIONS, sources: [...failing, SECOND], now: () => t });
      t += 15 * 60_000;
    }
    assert.equal(await indexed(host, SECOND.slug), true);
  });

  it("nor does one the Build is reading hold up the rest", async () => {
    const host = hostWith();
    assert.ok(await claimPlatform(host.kv, indexClaim(FIRST.slug), "build"));
    await maintain(host, OPTIONS);
    assert.equal(await indexed(host, SECOND.slug), true);
  });
});

describe("a platform not yet listed", () => {
  it("is listed before a set index is read, also on the slices that read an index first", async () => {
    const host = hostWith();
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(FIRST.slug);
    await host.kv.put(INDEX_FIRST_KEY, "1");
    const order: string[] = [];
    const upsert = host.kinds.upsert.bind(host.kinds);
    host.kinds.upsert = (...args) => {
      order.push("listed");
      return upsert(...args);
    };
    const fetch = host.http.fetch.bind(host.http);
    host.http.fetch = (request) => {
      if (request.url.startsWith("https://archive.org/advancedsearch")) order.push("index");
      return fetch(request);
    };
    await maintain(host, { ...OPTIONS, sources: [FIRST] });
    assert.equal(order[0], "listed");
    assert.ok(order.includes("index"));
  });

  it("goes before the clone lists, which only 1G1R reads", async () => {
    const listed = pinned("ps2");
    const LIST = JSON.stringify({ description: { name: "x" }, variants: [{ group: "Alpha", titles: [{ searchTerm: "Alpha" }] }] });
    for (const enabled of [false, true]) {
      const host = hostWith({ network: { [listed.url]: { bytes: utf8Encode(softlist("Alpha", "1")) }, [cloneListUrl({ folder: "clonelists", name: CLONE_LISTS.ps2! }, CLONE_LIST_SOURCE.ref)]: { bytes: utf8Encode(LIST) } } });
      host.settings.get = () => ({ oneGameOneRomEnabled: enabled });
      const now = Date.now();
      assert.ok(await claimPlatform(host.kv, SECOND.slug, "build"));
      const options = { sources: [listed, SECOND], prebuilt: null, buildIndex: false, budgetMs: 60_000 };
      await maintain(host, { ...options, buildRun: { startedAt: now - 1_000, aliveUntil: now + 600_000 } });
      assert.equal((await host.kv.get(cloneListKey("ps2"))) !== null, enabled);
      await maintain(host, { ...options, sources: [listed] });
      assert.ok((await host.kv.get(cloneListKey("ps2"))) !== null, "fetched once every game is listed");
    }
  });
});

describe("the health page's count", () => {
  it("leaves a platform that is not published, or has no set index, for later", async () => {
    const host = hostWith({ failing: /2600/ });
    await maintain(host, OPTIONS);
    await maintain(host, OPTIONS);
    await host.kv.delete(CENSUS_RUN_KEY);
    assert.deepEqual(Object.keys(await readCensus(host.kv)), [SECOND.slug], "only the one with a set index");
    assert.equal((await readCensus(host.kv))[SECOND.slug]?.listed, 1);

    const unpublished = hostWith();
    unpublished.kinds.upsert = () => {
      throw new Error("refused");
    };
    await maintain(unpublished, OPTIONS);
    await maintain(unpublished, OPTIONS);
    assert.deepEqual(await readCensus(unpublished.kv), {});
  });

  it("waits while a Build still has platforms to import, and so do the smart collections", async () => {
    const host = hostWith();
    // The Build holds the second platform, so this slice cannot import it.
    assert.ok(await claimPlatform(host.kv, SECOND.slug, "build"));
    const now = Date.now();
    const buildRun = { startedAt: now - 1_000, aliveUntil: now + 600_000 };
    const during = await maintain(host, { ...OPTIONS, buildRun });
    assert.ok((await host.kv.get(publishKey(FIRST.slug))) !== null);
    assert.doesNotMatch(during.detail, /census|smart collections/i);
    assert.deepEqual(await readCensus(host.kv), {});
    assert.equal(await indexed(host, FIRST.slug), false, "set indexes wait for the imports too");
  });
});

describe("a platform from the built catalogue", () => {
  it("is checked against the catalogue it came from, so the first check finds it unmoved", async () => {
    const base = prebuiltBase(INGEST_FORMAT);
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === FIRST.slug)!;
    const lists = Object.fromEntries([target.url!, ...(target.also ?? []).map((further) => further.url)].map((url) => [url, { bytes: utf8Encode(softlist("Alpha", "1")) }]));
    const catalogue = new CatalogueBuild("2026-12-10T00:00:00Z");
    Object.assign(catalogue.network, lists);
    const network = { ...asReleased(base, await catalogue.platform(FIRST.slug)), ...asReleased(base, catalogue.indexFile()) };
    const host = hostWith({ network });
    const options = { sources: [FIRST], cloneLists: false, buildIndex: false };
    assert.equal((await maintain(host, options)).ingested, 1);
    assert.match((await host.kv.get(fingerprintKey(FIRST.slug))) ?? "", new RegExp(prebuiltIndexName()), "the catalogue's own fingerprint");
    await host.kv.delete(checkedKey(FIRST.slug));
    assert.equal((await maintain(host, options)).refreshed, 0);
  });

  it("takes a newer catalogue at the next run, not a day later, and asks for its list once a run", async () => {
    const base = prebuiltBase(INGEST_FORMAT);
    const list = base + prebuiltIndexName();
    const pair = [FIRST, SECOND];
    const network: Record<string, { bytes: Uint8Array }> = {};
    const release = async (builtAt: string, title: string): Promise<void> => {
      const build = new CatalogueBuild(builtAt);
      for (const { slug } of pair) {
        const target = PINNED_PLATFORMS.find((platform) => platform.slug === slug)!;
        for (const url of [target.url!, ...(target.also ?? []).map((further) => further.url)]) build.network[url] = { bytes: utf8Encode(softlist(`${title} ${slug}`, slug === FIRST.slug ? "1" : "2")) };
        Object.assign(network, asReleased(base, await build.platform(slug)));
      }
      Object.assign(network, asReleased(base, build.indexFile()));
    };
    let etag = '"one"';
    await release("2026-12-10T00:00:00Z", "Alpha");
    const host = hostWith({ network, etag: () => etag });
    let asked = 0;
    const fetch = host.http.fetch.bind(host.http);
    host.http.fetch = async (request) => {
      if (request.url === list && request.method === "HEAD") asked += 1;
      const answer = await fetch(request);
      return request.url === list ? { ...answer, headers: { ...answer.headers, etag } } : answer;
    };
    clearPrebuiltIndex();
    const run = async () => {
      asked = 0;
      return await maintain(host, { sources: pair, cloneLists: false, buildIndex: false });
    };
    assert.equal((await run()).ingested, 2);
    await run();
    assert.equal((await run()).refreshed, 0);
    assert.equal(asked, 1, "nothing moved: one question for every platform");

    etag = '"two"';
    await release("2026-12-11T00:00:00Z", "Beta");
    assert.equal((await run()).refreshed, 2);
    assert.equal((await run()).refreshed, 0);
    await run();
    assert.equal(asked, 1);
  });

  it("is recorded as the catalogue it was read from, when a newer one is out before it is recorded", async () => {
    const base = prebuiltBase(INGEST_FORMAT);
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === FIRST.slug)!;
    const catalogue = new CatalogueBuild("2026-12-10T00:00:00Z");
    Object.assign(catalogue.network, Object.fromEntries([target.url!, ...(target.also ?? []).map((further) => further.url)].map((url) => [url, { bytes: utf8Encode(softlist("Alpha", "1")) }])));
    const host = hostWith({ network: { ...asReleased(base, await catalogue.platform(FIRST.slug)), ...asReleased(base, catalogue.indexFile()) }, etag: () => '"newer"' });
    const fetch = host.http.fetch.bind(host.http);
    host.http.fetch = async (request) => {
      const answer = await fetch(request);
      return request.url === base + prebuiltIndexName() && (request.method ?? "GET") === "GET" ? { ...answer, headers: { ...answer.headers, etag: '"read"' } } : answer;
    };
    await maintain(host, { sources: [FIRST], cloneLists: false, buildIndex: false });
    assert.match((await host.kv.get(fingerprintKey(FIRST.slug))) ?? "", /read/);
  });
});

describe("the order platforms are built in", () => {
  it("is the most used consoles first, then the rest as pinned", () => {
    const order = ingestable().map((source) => source.slug);
    assert.deepEqual(order.slice(0, 4), ["ps2", "nds", "gb", "gbc"]);
    assert.ok(order.indexOf("snes") < order.indexOf("3do"));
    assert.deepEqual([...order].sort(), PINNED_PLATFORMS.filter((platform) => platform.url !== null).map((platform) => platform.slug).sort());
    assert.ok(order.indexOf("acpc") < order.indexOf("arduboy"), "the rest keep their pinned order");
  });
});
