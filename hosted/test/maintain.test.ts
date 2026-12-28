// `/ether/maintain` — the scheduled maintenance slice.
//
// The behaviours pinned here are the ones a heartbeat makes easy to get wrong:
//
//   * a platform is ingested once, then left alone for 24 hours;
//   * a budget that is already spent starts nothing, rather than being killed after
//     paying for a download;
//   * a source that cannot be worked on is reported, not thrown;
//   * the setup step does real work, because the regression it fixes is a fresh
//     install that fails its own required check and never recovers.
//
// The fake clock in the budget test advances inside the download, which is where real
// time would go. Sleeping for seconds to prove a deadline is a test that makes the
// suite slow without testing anything more.

import { BUILD_HOLDER, BUILD_STARTED_KEY, claimPlatform } from "../src/intake/build-run.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { nextMaintainSlice } from "../src/routes/jobs.ts";
import { CLONELIST_RETRY_MS, refreshCloneList } from "../src/intake/clone-list.ts";
import { COLLECTION_REFRESH_MS, indexOrder, INDEX_FIRST_KEY, checkedKey, maintain, publishFailedKey } from "../src/intake/maintain.ts";
import { PLAYED_FOR_MS, WANTED_FOR_MS, notePlayed, noteWanted, playedSlugs, wantedSlugs } from "../src/intake/wanted.ts";
import { ART_SOURCE } from "../src/sources/artwork.ts";
import { CollectionIndexer } from "../src/providers/collections.ts";
import { Publisher, publishKey, publishRevKey, readPublishedParsed } from "../src/intake/publish.ts";
import { ITEM_SHAPE } from "../src/intake/items.ts";
import { publishedHashesKey } from "../src/intake/published-hashes.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { INGEST_FORMAT, Ingest } from "../src/sources/ingest.ts";
import { IndexStore, KEY_PREFIX } from "../src/sources/store.ts";
import { KIND_KEY, LIBRARY_KEY } from "../src/library.ts";
import { CLONE_LIST_SOURCE, CLONE_LISTS, cloneListKey, cloneListUrl, keepCloneListRef, loadCloneGroups, SUPPORTED_LISTS } from "../src/sources/clonelists.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { fingerprintKey } from "../src/sources/refresh.ts";
import { bodyOf } from "./body.ts";


/** A host whose owner has pressed Build: until then maintenance builds nothing (its own test). */
function startedHost(...args: ConstructorParameters<typeof MemoryHost>): MemoryHost {
  const host = new MemoryHost(...args);
  void host.kv.put(BUILD_STARTED_KEY, "1");
  return host;
}

/** The indexer as the shipping code builds it: payload in the blob cache, reference in KV. */
function indexerFor(host: MemoryHost): CollectionIndexer {
  return new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) });
}

const SOFTLIST = `<softwarelist name="x" description="Test">
<software name="Alpha (USA)"><description>Alpha</description><part name="cart"><dataarea name="rom">
<rom name="alpha.bin" size="1024" crc="11111111" sha1="${"a".repeat(40)}"/>
</dataarea></part></software>
<software name="Beta (Europe)"><description>Beta</description><part name="cart"><dataarea name="rom">
<rom name="beta.bin" size="2048" crc="22222222" sha1="${"b".repeat(40)}"/>
</dataarea></part></software>
</softwarelist>`;

/** A pinned source whose URL the compiler can see is present. */
function pinned(slug: string): { slug: string; url: string } {
  const source = PINNED_PLATFORMS.find((platform) => platform.slug === slug);
  if (!source?.url) throw new Error(`${slug} has no pinned source`);
  return { slug: source.slug, url: source.url };
}

// MAME software lists still pinned: most cartridge platforms read No-Intro from Hasheous since 2026-11-22.
const GB = pinned("atari2600");
const NES = pinned("vectrex");

/**
 * A host that serves the softlist for the named platforms and answers HEAD with
 * whatever validator the test wants.
 *
 * `etags` is a function so a test can move a source without rebuilding the host.
 */
function hostFor(
  sources: ReadonlyArray<{ slug: string; url: string }>,
  etags: () => Record<string, string> = () => ({}),
): MemoryHost {
  const network: Record<string, { bytes: Uint8Array; contentType?: string }> = {};
  for (const source of sources) {
    network[source.url] = { bytes: utf8Encode(SOFTLIST), contentType: "application/xml" };
  }

  const host = startedHost({ network });
  const original = host.http.fetch.bind(host.http);
  host.http.fetch = (request) => {
    if ((request.method ?? "GET").toUpperCase() === "HEAD") {
      const etag = etags()[request.url];
      return { status: 200, headers: etag ? { etag } : {}, body: "" };
    }
    // archive.org's set search answers, with no sets: these tests are about when an index is built,
    // and a search that fails builds nothing (ADR-0023), which has its own test.
    if (request.url.startsWith("https://archive.org/advancedsearch.php")) {
      return { status: 200, headers: {}, body: JSON.stringify({ response: { docs: [] } }) };
    }
    return original(request);
  };
  return host;
}

/** The publish record's `builtAt`, or null when the platform was never published. */
async function publishedBuiltAtFor(host: MemoryHost, slug: string): Promise<string | null> {
  const raw = await host.kv.get(`publish:v1:${slug}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { builtAt?: unknown };
    return typeof parsed.builtAt === "string" ? parsed.builtAt : null;
  } catch {
    return null;
  }
}

function headCount(host: MemoryHost): number {
  return host.requests.filter((request) => (request.method ?? "GET").toUpperCase() === "HEAD").length;
}

describe("a bounded maintenance slice", () => {
  it("ingests a platform, publishes it and reports both", async () => {
    const host = hostFor([GB]);

    const summary = await maintain(host, { sources: [GB] });
    assert.equal(summary.ok, true);
    assert.equal(summary.ingested, 1);
    assert.equal(summary.refreshed, 0);
    assert.equal(summary.published, 1);
    assert.equal(summary.pending, 0, "the only platform is done");
    assert.match(summary.detail, /1 of 1 platform imported/);
    assert.match(summary.detail, /1 in the library/);

    // The index is not the library: the console reads Ether's item store.
    assert.ok(
      host.storedItems(KIND_KEY).some((item) => item.fields?.platformSlug === GB.slug),
      "the ingested platform must reach the item store",
    );
  });

  it("takes a platform the owner left out out of the library and the RomM API, and puts it back without importing", async () => {
    const host = hostFor([GB, NES]);
    configure({ host });
    assert.equal((await maintain(host, { sources: [GB, NES] })).ingested, 2);
    const inLibrary = (slug: string) => host.storedItems(KIND_KEY).some((item) => item.fields?.platformSlug === slug);
    const listed = async () => (bodyOf(await dispatch({ method: "GET", path: "/api/platforms" })) as Array<{ slug: string }>).map((platform) => platform.slug);
    assert.ok(inLibrary(GB.slug) && (await listed()).includes(GB.slug));

    host.settings.get = () => ({ platformsLeftOut: [GB.slug] });
    assert.ok(!(await listed()).includes(GB.slug), "the RomM API stops listing it at once");
    const out = await maintain(host, { sources: [GB, NES] });
    assert.equal(out.ingested, 0);
    assert.ok(!inLibrary(GB.slug), "its games leave Ether's library");
    assert.ok(inLibrary(NES.slug));
    assert.equal(await host.kv.get(publishKey(GB.slug)), null);
    assert.ok(await new IndexStore(host.kv, host).platform(GB.slug), "its index stays for a return");

    host.settings.get = () => ({ platformsLeftOut: [] });
    const back = await maintain(host, { sources: [GB, NES] });
    assert.equal(back.ingested, 0, "put back, it is published from the index it kept");
    assert.ok(inLibrary(GB.slug) && (await listed()).includes(GB.slug));
  });

  it("takes out a platform left out during its first publish, which has no record yet", async () => {
    const host = hostFor([GB]);
    const store = new IndexStore(host.kv, host);
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv }).platform(GB.slug);
    // What a first publish cut off at its deadline leaves: games in Ether and their hashes, no record.
    await new Publisher(host, store).publish(GB.slug);
    await host.kv.delete(publishKey(GB.slug));
    assert.ok(host.storedItems(KIND_KEY).length > 0);

    host.settings.get = () => ({ platformsLeftOut: [GB.slug] });
    await maintain(host, { sources: [GB, NES] });
    assert.deepEqual(host.storedItems(KIND_KEY).filter((item) => item.fields?.platformSlug === GB.slug), []);
  });

  it("leaves a platform the Build is publishing until it is done, then takes it out", async () => {
    const host = hostFor([GB]);
    await maintain(host, { sources: [GB] });
    const held = host.storedItems(KIND_KEY).length;
    assert.ok(held > 0);
    host.settings.get = () => ({ platformsLeftOut: [GB.slug] });
    const claim = await claimPlatform(host.kv, GB.slug, BUILD_HOLDER);
    await maintain(host, { sources: [NES] });
    assert.equal(host.storedItems(KIND_KEY).filter((item) => item.fields?.platformSlug === GB.slug).length, held);
    await claim!.release();
    await maintain(host, { sources: [NES] });
    assert.equal(host.storedItems(KIND_KEY).filter((item) => item.fields?.platformSlug === GB.slug).length, 0);
  });

  it("takes out what a killed first publish wrote, and whatever a killed removal leaves, before it is put back whole", async () => {
    const mine = (host: MemoryHost) => host.storedItems(KIND_KEY).filter((item) => item.fields?.platformSlug === GB.slug).length;
    const games = 2;
    // Killed before its hashes were stored, the publish leaves games and the plan it wrote from; then the
    // removal is killed at each of its KV deletes in turn.
    for (let kill = 0; kill < 8; kill += 1) {
      const host = hostFor([GB]);
      const store = new IndexStore(host.kv, host);
      await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv }).platform(GB.slug);
      await new Publisher(host, store).publish(GB.slug);
      assert.equal(mine(host), games);
      await host.kv.delete(publishKey(GB.slug));
      await host.kv.delete(publishedHashesKey(GB.slug));

      const remove = host.kv.delete.bind(host.kv);
      let left = kill;
      host.kv.delete = (key) => {
        if (left === 0) throw new Error("killed");
        left -= 1;
        return remove(key);
      };
      await new Publisher(host, store).removePlatform(GB.slug).catch(() => 0);
      host.kv.delete = remove;
      const again = new Publisher(host, store);
      if (await again.mayHoldGames(GB.slug)) await again.removePlatform(GB.slug);
      assert.equal(mine(host), 0, `killed at delete ${kill}`);
      await again.publish(GB.slug);
      assert.equal(mine(host), games, `put back whole after a kill at delete ${kill}`);
    }
  });

  it("imports on a new install with no settings at all", async () => {
    const host = hostFor([GB]);
    host.settings.get = () => ({});
    assert.equal((await maintain(host, { sources: [GB] })).ingested, 1);
  });

  it("republishes, and imports nothing, when the owner changes which kinds are listed (ADR-0076)", async () => {
    const host = hostFor([GB]);
    assert.equal((await maintain(host, { sources: [GB] })).ingested, 1);
    const builtAt = (await new IndexStore(host.kv, host).platform(GB.slug))?.builtAt;
    assert.match(String((await readPublishedParsed(host, GB.slug))?.selection), /:kinds=fix,translation$/);
    host.settings.get = () => ({ listedKinds: ["hack", "fix", "translation"] });
    const changed = await maintain(host, { sources: [GB] });
    assert.equal(changed.ingested, 0);
    assert.equal(changed.refreshed, 0, "the catalogue holds every kind already");
    assert.equal((await new IndexStore(host.kv, host).platform(GB.slug))?.builtAt, builtAt);
    assert.match(String((await readPublishedParsed(host, GB.slug))?.selection), /:kinds=hack,fix,translation$/);
  });

  it("does not re-ingest a platform it checked inside 24 hours", async () => {
    const host = hostFor([GB], () => ({ [GB.url]: '"v1"' }));
    const first = await maintain(host, { sources: [GB] });
    assert.equal(first.ingested, 1);

    const downloads = host.cached.length;
    const heads = headCount(host);
    assert.ok(await host.kv.get(checkedKey(GB.slug)), "the ingest records when it was checked");

    const second = await maintain(host, { sources: [GB] });
    assert.equal(second.ingested, 0);
    assert.equal(second.refreshed, 0);
    assert.equal(second.published, 0);
    assert.equal(host.cached.length, downloads, "no second download inside the window");
    assert.equal(headCount(host), heads, "not even a HEAD inside the window");
    assert.match(second.detail, /checked in the last 24 hours/);
  });

  it("republishes a platform whose published selection no longer matches the setting", async () => {
    // **The bug this pins.** The repair phase compared `builtAt` and `shape`, both properties of
    // the *ingest*. Toggling 1G1R changes neither, so a platform that was already ingested never
    // reached `publish` again — and `publish` is the only thing that reads the selection. Measured
    // on a live install: 9,087 variants still published across 45 platforms, every one of their
    // records still saying `off`, while the setting showed `on`.
    const host = hostFor([{ slug: GB.slug, url: GB.url }], () => ({ [GB.url]: '"v1"' }));
    const first = await maintain(host, { sources: [GB] });
    assert.equal(first.ingested, 1);

    // A record that claims the selection was off, as an install published before the setting
    // existed would hold.
    const key = `publish:v1:${GB.slug}`;
    const before = JSON.parse((await host.kv.get(key))!);
    await host.kv.put(key, JSON.stringify({ ...before, selection: "off" }));
    host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: "USA, Europe" });

    // No re-ingest is due (the source is inside the 24 h window), so only the selection can make
    // this platform publish again.
    const second = await maintain(host, { sources: [GB] });
    assert.equal(second.ingested, 0, "the source is unchanged, so nothing is re-ingested");
    assert.ok(second.published >= 1, `the selection change must republish; got ${JSON.stringify(second)}`);
    const after = JSON.parse((await host.kv.get(key))!);
    assert.notEqual(after.selection, "off", "the record now carries the setting that is in force");
    assert.match(after.selection, /^on:/);
  });

  it("starts nothing when the budget is already spent", async () => {
    const host = hostFor([GB, NES]);

    const summary = await maintain(host, { sources: [GB, NES], budgetMs: 0 });
    assert.equal(summary.ingested, 0);
    assert.equal(summary.refreshed, 0);
    assert.equal(summary.published, 0);
    assert.equal(summary.pending, 2, "both platforms are still outstanding");
    assert.equal(host.cached.length, 0, "no download was started");
    assert.match(summary.detail, /waiting their turn/);
  });

  it("stops between units when the budget runs out, and says how much is left", async () => {
    const host = hostFor([GB, NES]);
    // Real time goes into the download, so that is where the fake clock advances. One
    // platform costs the whole budget, and the second must not be started.
    let clock = 0;
    const download = host.http.fetchToCache!.bind(host.http);
    host.http.fetchToCache = (request) => {
      const result = download(request);
      clock += 8_000;
      return result;
    };

    // The unit's estimate (6 s) and the slice's tail (2 s),, which `canStart` keeps free.
    const summary = await maintain(host, {
      sources: [GB, NES],
      budgetMs: 8_000,
      now: () => clock,
    });

    assert.equal(summary.ingested, 1, "the first unit fits in the budget");
    assert.equal(summary.refreshed, 0);
    assert.equal(summary.pending, 1, "the second is reported, not silently dropped");
    // The second unit ran out of budget; the index the published platform now needs is a
    // separate deferral, because it is a job's work rather than a heartbeat's.
    assert.match(summary.detail, /set index(es)? to build/);
    assert.match(summary.detail, /waiting their turn/);
  });

  it("rewrites a platform whose published field set moved, without a re-ingest", async () => {
    // The case this exists for: a plugin update that declares a new field. Every id, every
    // title and every timestamp is identical, so `builtAt` says "current" and this phase used
    // to skip the one platform that had to be rewritten — the new facet then stayed empty on
    // an install of 68,928 games until each platform happened to be re-ingested.
    const host = hostFor([GB], () => ({ [GB.url]: '"v1"' }));
    await maintain(host, { sources: [GB] });

    const key = publishKey(GB.slug);
    const record = JSON.parse((await host.kv.get(key)) ?? "{}") as Record<string, unknown>;
    assert.equal(record.shape, ITEM_SHAPE, "a publish records the field set it wrote");
    await host.kv.put(key, JSON.stringify({ ...record, shape: "platformSlug" }));
    await host.kv.put(publishRevKey(GB.slug), "edited-1"); // as a real write would

    const again = await maintain(host, { sources: [GB] });
    assert.equal(again.ingested, 0, "nothing has moved, so nothing is re-downloaded");
    assert.equal(again.published, 1, "the moved field set must still be written out");
    assert.match(again.detail, /1 platform to rewrite/, "and it is not silent");
  });

  it("waits an hour before retrying a publish Ether refused, instead of spending every slice on it", async () => {
    // Measured live: one item Ether would not take failed its platform's publish, and with phase 1
    // first in every 20-second slice, maintenance did nothing else.
    let clock = Date.parse("2026-11-20T00:00:00Z");
    const now = () => clock;
    const host = hostFor([GB], () => ({ [GB.url]: '"v1"' }));
    await maintain(host, { sources: [GB], now });
    const key = publishKey(GB.slug);
    const record = JSON.parse((await host.kv.get(key)) ?? "{}") as Record<string, unknown>;
    await host.kv.put(key, JSON.stringify({ ...record, shape: "platformSlug" }));
    await host.kv.put(publishRevKey(GB.slug), "edited-2"); // as a real write would
    // Without its item hashes the platform has every item to write, so the refusal is reached: a
    // record that still matched would (rightly) send nothing, and there would be nothing to refuse.
    await host.kv.delete(publishedHashesKey(GB.slug));
    const upsert = host.kinds!.upsert;
    let tries = 0;
    host.kinds!.upsert = () => {
      tries += 1;
      throw new Error("hints are larger than 16 KiB");
    };

    const failed = await maintain(host, { sources: [GB], now });
    assert.match(failed.detail, /publish failed/);
    const triesAfterFailure = tries;
    assert.ok(triesAfterFailure > 0);

    clock += 60_000;
    const waiting = await maintain(host, { sources: [GB], now });
    assert.equal(tries, triesAfterFailure, "not tried again within the hour");
    assert.match(waiting.detail, /waiting to retry/);

    clock += 60 * 60_000;
    host.kinds!.upsert = upsert;
    const retried = await maintain(host, { sources: [GB], now });
    assert.equal(retried.published, 1, "tried again after the hour, and it went through");
    assert.equal(await host.kv.get(publishFailedKey(GB.slug)), null, "a success clears the wait");
  });

  it("re-imports a platform an older build imported, though its source has not moved", async () => {
    // An import-format change (grouping, packing, ids) changes what an import produces while
    // the source stays put. Without this, a fix such as keeping alternate dumps apart reached an
    // existing install only when an owner pressed Build, or when the upstream file happened to move.
    const host = hostFor([GB], () => ({ [GB.url]: '"v1"' }));
    await maintain(host, { sources: [GB] });
    const store = new IndexStore(host.kv, host);
    const meta = await store.platform(GB.slug);
    assert.equal(meta?.format, INGEST_FORMAT, "an import records the format that produced it");

    // A platform written before the format was recorded.
    const { format: _dropped, ...older } = meta!;
    await host.kv.put(`${KEY_PREFIX}:${GB.slug}:meta`, JSON.stringify(older));

    const again = await maintain(host, { sources: [GB] });
    assert.equal(again.refreshed, 1, "re-imported though the source is unchanged");
    assert.equal((await store.platform(GB.slug))?.format, INGEST_FORMAT);
    assert.match(again.detail, /Imported 1 platform again for a newer import format/);

    const third = await maintain(host, { sources: [GB] });
    assert.equal(third.refreshed, 0, "and only once");
  });

  it("keeps the job going while platforms are left to re-import", async () => {
    // Measured live: a build that moved 23 platforms to new sources re-imported none, because every
    // slice spent 16 s of its 20 on a model call first (now held back by \`reimportPending\`) and the
    // job then ended, leaving the rest to the next 15-minute tick.
    const host = hostFor([GB, NES], () => ({ [GB.url]: '"v1"', [NES.url]: '"v1"' }));
    // Settled first, as the live install was: imported, published, nothing pending.
    for (let tick = 0; tick < 6 && (await maintain(host, { sources: [GB, NES] })).pending > 0; tick += 1);
    const store = new IndexStore(host.kv, host);
    // Both platforms imported from a source the pin no longer names, as after a build that moved them.
    for (const source of [GB, NES]) {
      const meta = (await store.platform(source.slug))! as unknown as Record<string, unknown>;
      await host.kv.put(`${KEY_PREFIX}:${source.slug}:meta`, JSON.stringify({ ...meta, source: { ...(meta.source as object), url: "https://example.test/old.xml" } }));
    }
    const slice = await maintain(host, { sources: [GB, NES] });
    assert.equal(slice.refreshed, 1, "one re-import a slice");
    assert.ok((slice.deferred ?? 0) > 0, "the platform left counts as deferred, so the job goes on");
  });

  it("re-imports every platform whose index the cache evicted in one slice, not one per tick (ADR-0028)", async () => {
    // A format re-import is capped to one a slice; a lost index is not, because the platform lists
    // nothing until it is back. Measured live: 69 of 73 lost at once.
    const host = hostFor([GB, NES], () => ({ [GB.url]: '"v1"', [NES.url]: '"v1"' }));
    await maintain(host, { sources: [GB, NES] });
    const store = new IndexStore(host.kv, host);
    const refs = new Set([(await store.platform(GB.slug))!.blob!.ref, (await store.platform(NES.slug))!.blob!.ref]);
    host.evict((ref) => !refs.has(ref));

    const again = await maintain(host, { sources: [GB, NES] });
    assert.equal(again.refreshed, 2, "both lost platforms re-imported in the same slice");
    assert.match(again.detail, /Imported 2 platforms again because Ether's cache dropped their index/);
    assert.equal(await store.lost(GB.slug), false);
    assert.equal(await store.probe(NES.slug), true);
  });

  it("restores a lost platform someone asked for before the other lost ones", async () => {
    // Measured live: 69 lost platforms came back about one a minute in a fixed order, and a request
    // for a PlayStation game waited behind sixty others.
    const host = hostFor([GB, NES], () => ({ [GB.url]: '"v1"', [NES.url]: '"v1"' }));
    await maintain(host, { sources: [GB, NES] });
    const store = new IndexStore(host.kv, host);
    const refs = new Set([(await store.platform(GB.slug))!.blob!.ref, (await store.platform(NES.slug))!.blob!.ref]);
    host.evict((ref) => !refs.has(ref)); // both lost
    await noteWanted(host.kv, [NES.slug]); // NES is listed after GB, and was asked for

    const writes: string[] = [];
    const put = host.kv.put.bind(host.kv);
    host.kv.put = (key: string, value: string) => {
      writes.push(key);
      return put(key, value);
    };
    await maintain(host, { sources: [GB, NES] });
    const first = (slug: string) => writes.findIndex((key) => key === `${KEY_PREFIX}:${slug}:meta`);
    assert.ok(first(NES.slug) >= 0 && first(GB.slug) >= 0, "both restored");
    assert.ok(first(NES.slug) < first(GB.slug), "the wanted one first");
  });

  it("restores a lost platform whose restore failed once its hour is up, before any other phase", async () => {
    // Measured 2026-12-05: the disk filled, 67 lost platforms failed to restore ("no space left on
    // device"), and each fell to the import phase, which the map phases left no time for.
    const host = hostFor([GB, NES], () => ({ [GB.url]: '"v1"', [NES.url]: '"v1"' }));
    await maintain(host, { sources: [GB, NES] });
    const store = new IndexStore(host.kv, host);
    const gbRef = (await store.platform(GB.slug))!.blob!.ref;
    host.evict((ref) => ref !== gbRef);
    await maintain(host, { sources: [GB, NES], budgetMs: 0 }); // notices the eviction, starts nothing
    assert.equal(await store.lost(GB.slug), true);
    // Its restore failed two hours ago.
    const failedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const progress = JSON.parse((await host.kv.get("ingest:v1:progress"))!) as { platforms: Record<string, unknown> };
    progress.platforms[GB.slug] = { state: "failed", detail: "no space left on device", at: failedAt };
    await host.kv.put("ingest:v1:progress", JSON.stringify(progress));
    await host.kv.put(`ingest:v1:platform:${GB.slug}`, JSON.stringify(progress.platforms[GB.slug]));

    const summary = await maintain(host, { sources: [GB, NES] });
    assert.match(summary.detail, /Imported 1 platform again because Ether's cache dropped their index/);
    assert.equal(await store.lost(GB.slug), false);
  });

  it("restores a lost index before resuming any publish, which could take the whole slice", async () => {
    // Measured live after an upgrade: phase 1 resumed one platform's full republish every slice,
    // deferred the rest for time, and 67 lost platforms waited half an hour without progress.
    const host = hostFor([GB, NES], () => ({ [GB.url]: '"v1"', [NES.url]: '"v1"' }));
    await maintain(host, { sources: [GB, NES] });
    const store = new IndexStore(host.kv, host);
    const gbRef = (await store.platform(GB.slug))!.blob!.ref;
    host.evict((ref) => ref !== gbRef); // keeps every blob but GB's index, which is lost
    await host.kv.delete(`publish:v1:${NES.slug}`); // NES needs a publish phase 1 would resume

    const writes: string[] = [];
    const put = host.kv.put.bind(host.kv);
    host.kv.put = (key: string, value: string) => {
      writes.push(key);
      return put(key, value);
    };
    const summary = await maintain(host, { sources: [GB, NES] });
    assert.match(summary.detail, /Imported 1 platform again because Ether's cache dropped their index/);
    const gbIndex = writes.findIndex((key) => key.startsWith(`${KEY_PREFIX}:${GB.slug}:`));
    const nesPublish = writes.indexOf(`publish:v1:${NES.slug}`);
    assert.ok(gbIndex >= 0, "the lost index was re-imported");
    assert.ok(nesPublish < 0 || gbIndex < nesPublish, "before the other platform's publish");
    assert.equal(await store.lost(GB.slug), false);
  });

  it("keeps a moved platform's finished import when its publish fails, and publishes it later", async () => {
    // The fingerprint is the source the catalogue was imported from, recorded once the import is
    // done. A publish that fails is the publish phase's to retry (the import's `builtAt` is not the
    // published one), so the next check does not throw the import away. Measured 2026-12-02: with
    // the fingerprint recorded only after a publish, an install during Amiga's last slice sent its
    // 42,996-member dump to be downloaded and read again.
    let clock = Date.parse("2026-12-02T08:00:00Z");
    const now = () => clock;
    const prints: Record<string, string> = { [GB.url]: '"v1"' };
    const host = hostFor([GB], () => prints);
    await maintain(host, { sources: [GB], now });
    await host.kv.delete(checkedKey(GB.slug));
    prints[GB.url] = '"v2"';
    // The new version's items must differ from what Ether holds for a publish to call the store at
    // all; dropping the item hashes makes every item one to write.
    await host.kv.delete(publishedHashesKey(GB.slug));
    const upsert = host.kinds!.upsert;
    host.kinds!.upsert = () => {
      throw new Error("the item store refused the batch");
    };

    const refused = await maintain(host, { sources: [GB], now });
    assert.equal(refused.refreshed, 1, "re-imported");
    assert.match(refused.detail, /publish failed/);
    assert.match((await host.kv.get(fingerprintKey(GB.slug))) ?? "", /v2/, "the import is current, published or not");

    // Even a day on, the check finds nothing moved: the import is not done again.
    clock += 25 * 60 * 60_000;
    await host.kv.delete(checkedKey(GB.slug));
    host.kinds!.upsert = upsert;
    const after = await maintain(host, { sources: [GB], now });
    assert.equal(after.refreshed, 0, "not re-imported");
    assert.equal(after.published, 1, "the publish phase published the import");
  });

  it("re-ingests a platform whose source moved, and remembers the new validator", async () => {
    const prints: Record<string, string> = { [GB.url]: '"v1"' };
    const host = hostFor([GB], () => prints);
    await maintain(host, { sources: [GB] });
    assert.match((await host.kv.get(fingerprintKey(GB.slug))) ?? "", /v1/);

    // Simulate a day passing without waiting for one, then move the source.
    await host.kv.delete(checkedKey(GB.slug));
    prints[GB.url] = '"v2"';

    const summary = await maintain(host, { sources: [GB] });
    assert.equal(summary.ingested, 0);
    assert.equal(summary.refreshed, 1);
    assert.match((await host.kv.get(fingerprintKey(GB.slug))) ?? "", /v2/);
  });

  it("counts a moved dump's part-read re-import as work, so the job reads on", async () => {
    // Measured 2026-12-02: the freshness check read a moved Amiga dump's re-import that stopped
    // part-way as a failure, so each job ended after one slice and the dump advanced 600 members a
    // 15-minute tick. A part-read is progress here as in every other import phase.
    const ARDUBOY = pinned("arduboy");
    const game = (name: string, sha1: string) => ({
      Name: name,
      Attributes: [{ attributeName: "ROMs", Value: [{ Name: `${name}.bin`, Size: 4096, Crc: sha1.slice(0, 8), Sha1: sha1, SignatureSource: "NoIntros", Country: { US: "United States" } }] }],
    });
    const dump = (names: string[]) =>
      zipBuild(names.map((name, i) => ({ name: `${name} (${i}).json`, data: utf8Encode(JSON.stringify(game(name, String(i + 1).repeat(40)))) })));
    const prints: Record<string, string> = { [ARDUBOY.url]: '"v1"' };
    // The memory host keeps this object, so the dump can be moved under it.
    const network: Record<string, { bytes: Uint8Array; contentType?: string }> = {
      [ARDUBOY.url]: { bytes: dump(["Alpha", "Beta"]), contentType: "application/zip" },
    };
    const host = startedHost({ network });
    const original = host.http.fetch.bind(host.http);
    host.http.fetch = (request) => {
      if ((request.method ?? "GET").toUpperCase() === "HEAD") return { status: 200, headers: { etag: prints[request.url] ?? "" }, body: "" };
      if (request.url.startsWith("https://archive.org/advancedsearch.php")) return { status: 200, headers: {}, body: JSON.stringify({ response: { docs: [] } }) };
      return original(request);
    };
    let ingested = 0;
    for (let i = 0; i < 6 && ingested === 0; i += 1) ingested = (await maintain(host, { sources: [ARDUBOY], dumps: true })).ingested;
    assert.equal(ingested, 1, "the first import finished");

    // A day on, the dump has moved: its re-import is read one member a slice.
    await host.kv.delete(checkedKey(ARDUBOY.slug));
    prints[ARDUBOY.url] = '"v2"';
    network[ARDUBOY.url] = { bytes: dump(["Alpha", "Beta", "Gamma", "Delta"]), contentType: "application/zip" };
    const slice = await maintain(host, { sources: [ARDUBOY], dumps: true, membersPerSlice: 1 });
    assert.equal(slice.partial, 1, slice.detail);
    assert.equal(slice.worked, true, "the job runs the next slice at once");
    assert.doesNotMatch(slice.detail, /re-ingest partial/, "not reported as a failure");
    assert.deepEqual(nextMaintainSlice(slice, { slices: 1 }), { slices: 2 });
  });

  it("reports a platform with no catalogue of its own instead of throwing", async () => {
    const host = hostFor([GB]);
    const noSource = PINNED_PLATFORMS.filter((platform) => platform.url === null);
    assert.ok(noSource.length > 0, "the pin still carries platforms with no catalogue of their own");

    // `windows` is pinned with no URL. Ingest's own answer to that is `unavailable`,
    // not an exception, and maintenance must carry that into the summary rather than
    // letting one unbuildable platform end the slice.
    const summary = await maintain(host, {
      sources: [{ slug: "windows", url: "https://example.invalid/no-source" }],
    });
    assert.equal(summary.ok, true);
    assert.equal(summary.ingested, 0);
    assert.match(summary.detail, /no game list exists/);
    assert.match(summary.detail, new RegExp(`${noSource.length} platforms with no catalogue of their own`));
  });
});

describe("the scheduled route", () => {
  it("answers the scheduled job path with the summary shape", async () => {
    const host = hostFor([GB]);
    configure({ host });

    const response = await dispatch({ method: "POST", path: "/ether/job/maintain" });
    assert.equal(response.status, 200, response.body);
    const body = bodyOf(response) as {
      ok: boolean;
      progress: string;
      ingested: number;
      refreshed: number;
      published: number;
      pending: number;
    };
    // The route works on `ingestable()`, which is the whole pin, so the fake network's
    // one reachable platform is ingested and the rest are reported as pending. That is
    // also the fresh-install shape the heartbeat sees.
    assert.equal(body.ok, true);
    assert.ok(body.ingested >= 1);
    assert.equal(body.refreshed, 0);
    assert.ok(body.published >= 1);
    assert.ok(body.pending > 0);
    assert.match(body.progress, /platforms/);
  });

  it("runs a real tick", async () => {
    const host = hostFor([GB]);
    configure({ host });
    const tick = await dispatch({ method: "POST", path: "/ether/job/maintain" });
    const body = bodyOf(tick) as { deferred?: boolean; progress?: string };
    assert.equal(tick.status, 200);
    assert.ok(body.progress, JSON.stringify(body));
    assert.notEqual(body.deferred, true);
  });

  it("absorbs a budget fault instead of counting it as a plugin failure", async () => {
    // Ether sends a deadline but not its unit budget, and a call that arrives before the grant is
    // applied gets 10,000 units — exactly one second. This route then overruns and throws.
    // Measured on a real install: ten in a row and the host **disabled the plugin**, costing the
    // client the whole library over a scheduled tick that was never going to fit.
    //
    // Only budget faults are absorbed; a genuine bug must still surface.
    const host = hostFor([GB]);
    configure({ host });
    host.kv.get = () => {
      throw new Error("__ETHER_FAULT__governance budget exceeded");
    };
    const deferred = await dispatch({ method: "POST", path: "/ether/job/maintain" });
    const answered = bodyOf(deferred) as { deferred?: boolean; progress?: string };
    assert.equal(deferred.status, 200, "a one-second budget is not a plugin failure");
    assert.equal(answered.deferred, true);
    assert.match(answered.progress ?? "", /tried again within 15 minutes/);

    // A real error is NOT swallowed.
    host.kv.get = () => {
      throw new Error("something genuinely broken");
    };
    const failed = await dispatch({ method: "POST", path: "/ether/job/maintain" }).catch(
      (caught: Error) => ({ status: 0, body: { detail: caught.message } }),
    );
    assert.notEqual(failed.status, 200, "an unrelated failure must still be reported");
  });

  it("starts the maintenance job from the scheduled route", async () => {
    // The manifest schedules `/ether/schedule/maintain`; its reply names the job Ether starts
    // (ether#589). A typo in the manifest is caught by the manifest test, a missing route here.
    const host = hostFor([GB]);
    configure({ host });

    const response = await dispatch({ method: "POST", path: "/ether/schedule/maintain" });
    assert.equal(response.status, 200, response.body);
    assert.deepEqual(bodyOf(response), { job: "/ether/job/maintain", label: "Keeping the catalogue up to date" });
  });

  it("continues while a slice does work, and ends at the first slice that does none", async () => {
    const host = hostFor([GB]);
    configure({ host });

    const first = bodyOf(await dispatch({ method: "POST", path: "/ether/job/maintain" })) as {
      done: boolean;
      continueInMs?: number;
      continuation?: { slices: number };
      ingested: number;
    };
    assert.ok(first.ingested >= 1);
    assert.equal(first.done, false, "a slice that imported something asks for another");
    assert.equal(first.continueInMs, 0);
    assert.deepEqual(first.continuation, { slices: 1 });

    // Run it out: the fake network has one reachable platform, so the job settles quickly.
    let last = first as { done: boolean; continuation?: { slices: number } };
    for (let call = 0; call < 10 && !last.done; call += 1) {
      const reply = await dispatch({
        method: "POST",
        path: "/ether/job/maintain",
        body: JSON.stringify({ continuation: last.continuation }),
      });
      last = bodyOf(reply) as typeof last;
    }
    assert.equal(last.done, true, "a slice with nothing to do ends the job instead of spinning it");
    assert.equal(last.continuation, undefined);
  });

  it("goes on for two slices that ran out of time with nothing done, then ends", () => {
    // A 20 s slice can spend itself on one slow step that fails and defer everything after it.
    const idleSlice = { worked: false, deferred: 31 };
    const first = nextMaintainSlice(idleSlice, { slices: 3 });
    assert.deepEqual(first, { slices: 4, idle: 1 });
    const second = nextMaintainSlice(idleSlice, first!);
    assert.deepEqual(second, { slices: 5, idle: 2 });
    assert.equal(nextMaintainSlice(idleSlice, second!), null, "bounded, so a step that always fails cannot spin it");
    assert.deepEqual(nextMaintainSlice({ ...idleSlice, worked: true }, second!), { slices: 6 }, "work resets the count");
    assert.equal(nextMaintainSlice({ ...idleSlice, deferred: 0 }, { slices: 1 }), null, "nothing left: done");
    assert.deepEqual(nextMaintainSlice({ worked: true, deferred: 0 }, { slices: 1 }), { slices: 2 }, "work with nothing deferred still goes on");
  });

  it("no longer skips a heavy dump, because a dump is read a slice at a time", async () => {
    // This test used to assert that a `heavy` source was left alone and reported as "waiting for
    // the owner's catalogue build". That was the workaround: `Ingest.platform` read every member of
    // a dump in one uninterruptible call, so no budget could stop it. Measured on a real install,
    // the 3DS dump (5,760 members) ran three minutes past a four-minute slice.
    //
    // The read is now resumable, so the heartbeat starts one and reports `partial`. What matters
    // here is that a heavy source is **attempted**: the old behaviour made those 17 platforms
    // unreachable without a manual build.
    const host = startedHost();
    configure({ host });
    const slice = await maintain(host, {
      budgetMs: 60_000,
      sources: [{ slug: "3ds", url: "https://example.test/3ds.zip", heavy: true }],
      now: () => Date.now(),
    });
    // The stub network has no 3DS zip, so this fails at the fetch — the point is that it tried,
    // and that the report does not claim the platform is waiting for an owner.
    assert.doesNotMatch(slice.detail, /owner's catalogue build/);
    assert.match(slice.detail, /3ds/);
  });

  it("defers a dump the heartbeat is not allowed to start, and names it", async () => {
    // The heartbeat has a 12-second budget. A dump slice is bounded by member count instead,
    // and one measured 216 s to advance 600 of 5,760 members — so it either overshoots the
    // budget by minutes or, with a slice small enough to fit, never finishes. Dumps are the
    // job's work; the heartbeat defers them.
    const host = startedHost();
    configure({ host });
    const slice = await maintain(host, {
      budgetMs: 60_000,
      sources: [{ slug: "3ds", url: "https://example.test/3ds.zip", heavy: true }],
      dumps: false,
      now: () => Date.now(),
    });
    // Deferred, not attempted: a deferral leaves the platform pending with nothing downloaded.
    assert.match(slice.detail, /waiting their turn|left to the Build/);
    assert.doesNotMatch(slice.detail, /3ds: (failed|ingested)/);
  });

  it("starts a dump when the slice is allowed to, so the job path still progresses", async () => {
    // The mirror of the test above. Without this, `dumps: false` could be applied everywhere
    // and no dump would ever be read.
    const host = startedHost();
    configure({ host });
    const slice = await maintain(host, {
      budgetMs: 60_000,
      sources: [{ slug: "3ds", url: "https://example.test/3ds.zip", heavy: true }],
      dumps: true,
      now: () => Date.now(),
    });
    // The stub network has no 3DS zip, so it fails at the fetch — which proves it was attempted.
    assert.match(slice.detail, /3ds/);
  });

  it("rebuilds a set index that has gone stale, without a button", async () => {
    // The index is a map of *links* to archive.org items, and links rot: an item is
    // republished, a set is de-magnetised. Nothing rebuilt it on a schedule before this —
    // only the owner's button did — so an install nobody pressed kept the index it built on
    // day one, and a dead link is indistinguishable from "we do not have this game".
    const host = hostFor([GB]);
    configure({ host });
    // Ingest first: the phase only refreshes platforms already in the catalogue.
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(GB.slug);

    // An index built longer ago than the window allows.
    const old = new Date(Date.now() - COLLECTION_REFRESH_MS - 60_000).toISOString();
    await indexerFor(host).build(GB.slug, [], { now: () => new Date(old) });

    const slice = await maintain(host, {
      budgetMs: 60_000,
      sources: [{ slug: GB.slug, url: GB.url, heavy: false }],
      dumps: false,
      now: () => Date.now(),
    });
    assert.equal(slice.reindexed, 1, slice.detail);
    assert.match(slice.detail, /Rebuilt 1 set index\./);

    // And the rebuild moved `builtAt`, so the next tick leaves it alone.
    const rebuilt = await indexerFor(host).load(GB.slug);
    assert.ok(rebuilt && Date.parse(rebuilt.builtAt) > Date.parse(old));
  });

  it("leaves a fresh index alone, so a 15-minute heartbeat does not re-index constantly", async () => {
    const host = hostFor([GB]);
    configure({ host });
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(GB.slug);
    await indexerFor(host).build(GB.slug, []);

    const slice = await maintain(host, {
      budgetMs: 60_000,
      sources: [{ slug: GB.slug, url: GB.url, heavy: false }],
      dumps: false,
      now: () => Date.now(),
    });
    assert.equal(slice.reindexed, 0, slice.detail);
    assert.doesNotMatch(slice.detail, /index rebuilt/);
  });

  it("builds an index for a published platform that has none", async () => {
    // **Lazy, not a sweep.** Building every platform's index up front costs 38 searches plus
    // a metadata read per set for consoles nobody opened. A platform's index is built once its
    // catalogue is published — the moment a game on it becomes browsable — because without one
    // a published game resolves to nothing.
    const host = hostFor([GB]);
    configure({ host });
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(GB.slug);

    // Publish it, which is what makes its games browsable.
    await new Publisher(host, new IndexStore(host.kv, host)).publish(GB.slug);
    assert.equal(await indexerFor(host).load(GB.slug), null, "nothing yet");

    const slice = await maintain(host, {
      budgetMs: 60_000,
      sources: [{ slug: GB.slug, url: GB.url, heavy: false }],
      dumps: false,
      now: () => Date.now(),
    });
    assert.equal(slice.reindexed, 1, slice.detail);
    assert.ok(await indexerFor(host).load(GB.slug), "the index now exists");
  });

  it("rebuilds a set index whose blobs the cache evicted, instead of answering no source for ever", async () => {
    // Measured live: GBA's set index and all 16 lookup buckets were evicted with the catalogue's
    // index; the KV pointers stayed, so the platform read as indexed and every play answered 409.
    const host = hostFor([GB]);
    configure({ host });
    const source = { slug: GB.slug, url: GB.url, heavy: false };
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(GB.slug);
    await new Publisher(host, new IndexStore(host.kv, host)).publish(GB.slug);
    await maintain(host, { budgetMs: 60_000, sources: [source], dumps: false, now: () => Date.now() });
    assert.ok(await indexerFor(host).load(GB.slug), "built");

    const pointer = (await host.kv.get(`collections:v1:${GB.slug}`))!;
    host.evict((ref) => ref !== pointer); // keeps everything but the set index
    assert.equal(await indexerFor(host).load(GB.slug), null, "an evicted index reads as none");
    assert.equal(await host.kv.get(`collections:v1:${GB.slug}`), null, "and its pointer is dropped");

    const slice = await maintain(host, { budgetMs: 60_000, sources: [source], dumps: false, now: () => Date.now() });
    assert.equal(slice.reindexed, 1, slice.detail);
    assert.ok(await indexerFor(host).load(GB.slug), "rebuilt");
  });

  it("publishes an ingested platform first, and only then pays to index it", async () => {
    // **The order is the guarantee.** Publishing runs before the ingest phases, because a dump
    // slice can consume a whole tick — measured live: one 240 s tick read dumps until
    // "62 deferred for time", so publishing never ran, 38 platforms kept a stale selection and no
    // search index was ever written.
    //
    // The set index is still gated on *published*, so a platform whose publish cannot happen
    // still costs no metadata reads. Here publishing succeeds, so the index is then correct to
    // build: "publish means playable" is the promise, and without an index a published game
    // resolves to nothing.
    const host = hostFor([GB]);
    configure({ host });
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(GB.slug);

    const slice = await maintain(host, {
      budgetMs: 60_000,
      sources: [{ slug: GB.slug, url: GB.url, heavy: false }],
      dumps: false,
      now: () => Date.now(),
    });
    // It was ingested, so the repair phase published it…
    assert.equal(await publishedBuiltAtFor(host, GB.slug) !== null, true, "the repair phase published it");
    // …and because it is now published, indexing it is the documented follow-on rather than
    // metadata reads spent on an invisible platform.
    assert.equal(slice.reindexed, 1);
  });

  it("does no work when the host's deadline has already passed", async () => {
    const host = hostFor([GB]);
    configure({ host });

    const response = await dispatch({
      method: "POST",
      path: "/ether/job/maintain",
      headers: { "x-ether-deadline": "2000-01-01T00:00:00Z" },
    });
    assert.equal(response.status, 200, response.body);
    const body = bodyOf(response) as { ingested: number; pending: number };
    assert.equal(body.ingested, 0, "a spent deadline starts no download");
    assert.ok(body.pending > 0);
    assert.equal(host.cached.length, 0);
  });
});

describe("the setup step on a fresh install", () => {
  it("answers instantly and reports what is happening", async () => {
    // Measured on a real install: doing a chunk of the build here was killed by Ether at its
    // hard 20 s setup cap ("The plugin did not answer"), because one DAT download can exceed it.
    // So the step does no network work at all -- it reads status and returns.
    const host = hostFor([GB]);
    configure({ host });

    const started = Date.now();
    const response = await dispatch({ method: "GET", path: "/ether/v1/setup/catalogue/test" });
    const elapsed = Date.now() - started;
    assert.equal(response.status, 200, response.body);

    const body = bodyOf(response) as {
      ok: boolean;
      detail: string;
      done: number;
      total: number;
      games: number;
    };
    // No fetch was made, so this is a KV read and must be fast by a wide margin.
    assert.ok(elapsed < 2000, `took ${elapsed} ms; the step must not touch the network`);
    assert.equal(host.requests.length, 0, "the step must not fetch anything");
    assert.equal(typeof body.done, "number");
    assert.equal(typeof body.total, "number");
  });

  it("waits with nothing ingested and no build running, and says nothing is imported until Build", async () => {
    // **Changed with the guided setup (Ether v0.4.0):** this step used to pass at once, because it
    // was required and a required step that fails hides the library (`SetupBlockers`). No step is
    // required now (`test/manifest.test.ts`), so waiting hides nothing, and the wizard calls a
    // `waitFor` step every 4 s until a build is running (`test/guided-setup.test.ts`).
    const host = new MemoryHost();
    configure({ host });

    const response = await dispatch({ method: "GET", path: "/ether/v1/setup/catalogue/test" });
    const body = bodyOf(response) as { ok: boolean; detail: string; games: number };
    assert.equal(body.ok, false);
    assert.equal(body.games, 0);
    assert.match(body.detail, /^Choices saved\. Press Build the catalogue to start\.$/);
    assert.ok(body.detail.length < 320, body.detail);
  });

  it("reports the game count once something is ready", async () => {
    const host = hostFor([GB]);
    configure({ host });
    // The heartbeat is what does the work now.
    await dispatch({ method: "POST", path: "/ether/job/maintain" });

    const response = await dispatch({ method: "GET", path: "/ether/v1/setup/catalogue/test" });
    const body = bodyOf(response) as { ok: boolean; detail: string; games: number };
    assert.equal(body.ok, true);
    assert.ok(body.games > 0, body.detail);
    assert.match(body.detail, /^[\d,]+ games? on 1 of 82 platforms\./, "counted in platforms the catalogue can build");
    assert.match(body.detail, /The rest follow by themselves\.$/);
  });
});

describe("curated clone lists", () => {
  // `ps2` has a list upstream (`Sony - PlayStation 2 (Redump)`), so the fetch path can be driven
  // without inventing a platform mapping.
  const PS2 = "ps2";
  const LIST_URL = cloneListUrl({ folder: "clonelists", name: CLONE_LISTS[PS2]! }, CLONE_LIST_SOURCE.ref);
  const LIST = JSON.stringify({
    description: { name: "Sony - PlayStation 2 (Redump)", lastUpdated: "2026-01-02 11:07:19" },
    variants: [{ group: "Air Raiders", titles: [{ searchTerm: "Air Raiders" }, { searchTerm: "Bogey Blaster" }] }],
  });

  function hostWithList(): MemoryHost {
    const host = startedHost({
      network: {
        ...Object.fromEntries(
          [pinned(PS2)].map((source) => [source.url, { bytes: utf8Encode(SOFTLIST), contentType: "application/xml" }]),
        ),
        [LIST_URL]: { bytes: utf8Encode(LIST), contentType: "application/json" },
      },
    });
    return host;
  }

  it("fetches one due list and caches it in the blob cache", async () => {
    const host = hostWithList();
    // The platform must look published for the tick to consider it.
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(PS2);

    const slice = await maintain(host, {
      budgetMs: 120_000,
      sources: [pinned(PS2)],
      dumps: false,
      buildIndex: false,
      now: () => Date.now(),
    });

    assert.deepEqual(slice.cloneLists, [PS2], slice.detail);
    assert.match(slice.detail, /Fetched the clone list for ps2/);
    const ref = await host.kv.get(cloneListKey(PS2));
    assert.ok(ref, "the reference is stored");
    assert.match(ref!, /^blob:/, "and it is a reference, not the list itself");
  });

  it("leaves a fresh list alone, so the heartbeat is not a fetch loop", async () => {
    const host = hostWithList();
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(PS2);
    const options = {
      budgetMs: 120_000,
      sources: [pinned(PS2)],
      dumps: false,
      buildIndex: false,
      now: () => Date.now(),
    };
    const first = await maintain(host, options);
    assert.deepEqual(first.cloneLists, [PS2]);
    const second = await maintain(host, options);
    assert.equal(second.cloneLists, undefined, "a list fetched seconds ago is not fetched again");
    const later = await maintain(host, { ...options, now: () => Date.now() + 60 * 24 * 60 * 60 * 1000 });
    assert.equal(later.cloneLists, undefined, "nor ever: a commit's files do not change");
  });

  it("fetches the lists again from the commit a newer catalogue names, and drops the earlier version's keys", async () => {
    const host = hostWithList();
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(PS2);
    for (const part of ["", ":due", ":fetched"]) await host.kv.put(`clonelists:v1:${PS2}${part}`, "x");
    const commit = "0123456789abcdef0123456789abcdef01234567";
    await keepCloneListRef(host.kv, commit);
    const asked: string[] = [];
    const fetch = host.http.fetch.bind(host.http);
    host.http.fetch = async (request) => {
      asked.push(request.url);
      return await fetch({ ...request, url: request.url.replace(commit, CLONE_LIST_SOURCE.ref) });
    };
    const slice = await maintain(host, { budgetMs: 120_000, sources: [pinned(PS2)], dumps: false, buildIndex: false, now: () => Date.now() });
    assert.deepEqual(slice.cloneLists, [PS2], slice.detail);
    assert.ok(asked.includes(cloneListUrl({ folder: "clonelists", name: CLONE_LISTS[PS2]! }, commit)));
    assert.deepEqual(await host.kv.list("clonelists:v1:"), []);
  });

  it("stores nothing when a list's languages could not be read, but does without those it has none of", async () => {
    const host = hostWithList();
    const metadata = cloneListUrl({ folder: "metadata", name: CLONE_LISTS[PS2]! }, CLONE_LIST_SOURCE.ref);
    const fetch = host.http.fetch.bind(host.http);
    let status = 500;
    host.http.fetch = async (request) => (request.url === metadata ? { ...(await fetch(request)), status } : await fetch(request));
    assert.equal(await refreshCloneList(host, PS2, () => 0), "failed");
    assert.equal(await host.kv.get(cloneListKey(PS2)), null);
    status = 404;
    assert.equal(await refreshCloneList(host, PS2, () => CLONELIST_RETRY_MS), "fetched");
  });

  it("keeps the releases RetroAchievements supports with the list", async () => {
    const host = hostWithList();
    const supported = cloneListUrl({ folder: "retroachievements", name: SUPPORTED_LISTS[PS2]![0]! }, CLONE_LIST_SOURCE.ref);
    const fetch = host.http.fetch.bind(host.http);
    host.http.fetch = async (request) =>
      request.url === supported ? { ...(await fetch({ ...request, url: LIST_URL })), body: JSON.stringify({ retroachievements: [{ name: "Air Raiders (USA)", sha1: "" }] }) } : await fetch(request);
    assert.equal(await refreshCloneList(host, PS2, () => 0), "fetched");
    const list = await loadCloneGroups(host.kv, new BlobStore(host, LIBRARY_KEY), PS2);
    assert.ok(list?.supports!(["Air Raiders (USA)"], []));
  });

  it("waits an hour after a list that could not be fetched, then asks again", async () => {
    const host = hostWithList();
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(PS2);
    let asked = 0;
    let down = true;
    const fetch = host.http.fetch.bind(host.http);
    host.http.fetch = async (request) => {
      if (request.url !== LIST_URL) return await fetch(request);
      asked += 1;
      return down ? { ...(await fetch(request)), status: 503 } : await fetch(request);
    };
    let clock = Date.now();
    const slice = async () => await maintain(host, { budgetMs: 120_000, sources: [pinned(PS2)], dumps: false, buildIndex: false, now: () => clock });
    assert.match((await slice()).detail, /the clone list could not be fetched/);
    clock += CLONELIST_RETRY_MS - 60_000;
    assert.doesNotMatch((await slice()).detail, /clone list/);
    assert.equal(asked, 1);
    down = false;
    clock += 60_000;
    assert.deepEqual((await slice()).cloneLists, [PS2]);
  });

  it("does nothing for a platform with no list upstream", async () => {
    // `gb` is MAME-sourced: it already publishes `cloneof`, so a list would add nothing and the URL
    // would 404.
    const host = hostFor([GB]);
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(GB.slug);
    const slice = await maintain(host, {
      budgetMs: 120_000,
      sources: [GB],
      dumps: false,
      buildIndex: false,
      now: () => Date.now(),
    });
    assert.equal(slice.cloneLists, undefined);
  });
});

describe("moving the cover source (ADR-0029)", () => {
  it("republishes a platform published before the move, with no re-import", async () => {
    const host = hostFor([GB], () => ({ [GB.url]: '"v1"' }));
    await maintain(host, { sources: [GB] });
    const key = publishKey(GB.slug);
    const record = JSON.parse((await host.kv.get(key)) ?? "{}") as Record<string, unknown>;
    assert.equal(record.art, ART_SOURCE, "a publish records the cover source it used");

    // A record from the build that served libretro URLs.
    delete record.art;
    await host.kv.put(key, JSON.stringify(record));
    await host.kv.put(publishRevKey(GB.slug), "edited-art"); // as a real write would
    const again = await maintain(host, { sources: [GB] });
    assert.equal(again.ingested, 0, "nothing is re-downloaded");
    assert.equal(again.published, 1, "the platform is republished for its covers");
    assert.equal((JSON.parse((await host.kv.get(key))!) as { art?: string }).art, ART_SOURCE);
  });
});

describe("platforms wanted while lost", () => {
  it("keeps the most recent request first and forgets one after an hour", async () => {
    const host = startedHost();
    await noteWanted(host.kv, ["psx"], 1_000);
    await noteWanted(host.kv, ["gba"], 2_000);
    assert.deepEqual(await wantedSlugs(host.kv, 3_000), ["gba", "psx"]);
    assert.deepEqual(await wantedSlugs(host.kv, 1_000 + WANTED_FOR_MS + 1), ["gba"]);
  });
});

describe("sharing a tick", () => {
  // Measured on a copy whose cache had evicted 67 indexes: restores took every tick, publishing got
  // one 25-item batch a tick, and no set index was built for hours.
  async function staleGbAndNesToRepublish(): Promise<MemoryHost> {
    const host = hostFor([GB, NES]);
    configure({ host });
    for (const source of [GB, NES]) {
      await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store: new IndexStore(host.kv, host), kv: host.kv }).platform(source.slug);
    }
    await maintain(host, { budgetMs: 60_000, sources: [GB, NES], dumps: false, now: () => Date.now() });
    const old = new Date(Date.now() - COLLECTION_REFRESH_MS - 60_000).toISOString();
    await indexerFor(host).build(GB.slug, [], { now: () => new Date(old) });
    // Listed already, and to be written again: a platform never listed goes before any index.
    const key = `publish:v1:${NES.slug}`;
    await host.kv.put(key, JSON.stringify({ ...(JSON.parse((await host.kv.get(key))!) as object), builtAt: "before" }));
    await host.kv.delete(publishRevKey(NES.slug));
    return host;
  }

  function recordWrites(host: MemoryHost): string[] {
    const writes: string[] = [];
    const put = host.kv.put.bind(host.kv);
    host.kv.put = (key: string, value: string) => {
      writes.push(key);
      return put(key, value);
    };
    return writes;
  }

  it("builds a due set index before publishing on alternate ticks", async () => {
    const host = await staleGbAndNesToRepublish();
    await host.kv.put(INDEX_FIRST_KEY, "1");
    const writes = recordWrites(host);
    const slice = await maintain(host, { budgetMs: 60_000, sources: [GB, NES], dumps: false, now: () => Date.now() });
    assert.equal(slice.reindexed, 1, slice.detail);
    const index = writes.findIndex((key) => key.startsWith("collections:"));
    const publish = writes.indexOf(`publish:v1:${NES.slug}`);
    assert.ok(index >= 0 && publish >= 0, slice.detail);
    assert.ok(index < publish, "the index before the publish");
    assert.equal(await host.kv.get(INDEX_FIRST_KEY), "0", "and the next tick publishes first");
  });

  it("builds it first in a 20 s slice whose setup took a second, publishing due (2026-12-18)", async () => {
    // The early index kept publishing's window free and had half of what was left: 9.5 s of a slice
    // after its setup, under its 10 s estimate, so no index was built while anything was to publish.
    const host = await staleGbAndNesToRepublish();
    await host.kv.put(INDEX_FIRST_KEY, "1");
    const base = Date.now();
    let calls = 0;
    // The slice's start, then every later reading 1.5 s on: the setup's cost.
    const now = (): number => base + (calls++ === 0 ? 0 : 1_500);
    const slice = await maintain(host, { budgetMs: 20_000, sources: [GB, NES], dumps: false, now });
    assert.equal(slice.reindexed, 1, slice.detail);
  });

  it("publishes first on the other ticks, and still builds the index after", async () => {
    const host = await staleGbAndNesToRepublish();
    await host.kv.put(INDEX_FIRST_KEY, "0");
    const writes = recordWrites(host);
    const slice = await maintain(host, { budgetMs: 60_000, sources: [GB, NES], dumps: false, now: () => Date.now() });
    assert.equal(slice.reindexed, 1, slice.detail);
    const index = writes.findIndex((key) => key.startsWith("collections:"));
    const publish = writes.indexOf(`publish:v1:${NES.slug}`);
    assert.ok(publish >= 0 && index > publish, "the publish before the index");
  });
});

describe("restoring lost dumps", () => {
  // A dump's slice takes half a tick by design, so several lost dumps restoring at once took all of
  // it; now one part-read restore runs a tick and the rest of the tick goes to everything else.
  function dumpZip(prefix: string) {
    const game = (name: string, sha1: string) => ({
      Name: name,
      Attributes: [{ attributeName: "ROMs", Value: [{ Name: `${name}.bin`, Size: 1024, Crc: "11111111", Sha1: sha1, SignatureSource: "NoIntros", Country: { US: "United States" } }] }],
    });
    return zipBuild(
      ["A", "B", "C"].map((letter, i) => ({ name: `${prefix}${letter} (${i}).json`, data: utf8Encode(JSON.stringify(game(`${prefix} ${letter}`, String(i + 1).repeat(40)))) })),
    );
  }

  it("reads one part-read restore a tick, not every lost dump at once", async () => {
    const one = pinned("3do");
    // Any Hasheous platform the import reads as a plain mixed dump (64DD is pinned to No-Intro).
    const two = pinned("acpc");
    const host = startedHost({
      network: {
        [one.url]: { bytes: dumpZip("Three "), contentType: "application/zip" },
        [two.url]: { bytes: dumpZip("Disk "), contentType: "application/zip" },
      },
    });
    configure({ host });
    const options = { budgetMs: 600_000, sources: [one, two], membersPerSlice: 1, now: () => Date.now() };
    // Import both whole first (a few slices each), so both have an index to lose.
    for (let i = 0; i < 12; i++) await maintain(host, options);
    const store = new IndexStore(host.kv, host);
    assert.equal(await store.probe(one.slug), true);
    assert.equal(await store.probe(two.slug), true);
    host.evict(() => false);
    await store.lost(one.slug);
    await store.lost(two.slug);

    const cursors = async () =>
      (await host.kv.list("ingest:v1:progress:dump:")).filter((key) => key.endsWith(one.slug) || key.endsWith(two.slug)).length;
    const slice = await maintain(host, options);
    assert.match(slice.detail, /part-read/, slice.detail);
    assert.equal(await cursors(), 1, "only one lost dump was sliced this tick");
  });
});

describe("set indexes falling due together", () => {
  it("are rebuilt emptiest first, an unknown count last, ties in catalogue order", () => {
    const counts = new Map([["nes", 28488], ["gbc", 1], ["x1", 1], ["odyssey", 0], ["old", -1]]);
    assert.deepEqual(indexOrder(["nes", "gbc", "old", "x1", "odyssey"], counts), ["odyssey", "gbc", "x1", "nes", "old"]);
  });

  // Live, 2026-12-18: after an update made every index due, Xbox (34 trusted sets, its games listed as
  // the XISO the index finds, and the platform the owner plays) was rebuilt last, emptiest-first.
  it("rebuilds played platforms first, then those whose listing the index decides", () => {
    const counts = new Map([["xbox", 900], ["psx", 4000], ["odyssey", 0], ["nes", 28488], ["x1", 3]]);
    const listed = new Set(["xbox", "psx"]);
    assert.deepEqual(indexOrder(["nes", "x1", "psx", "odyssey", "xbox"], counts, [], listed), ["xbox", "psx", "odyssey", "x1", "nes"]);
    assert.deepEqual(indexOrder(["nes", "x1", "psx", "odyssey", "xbox"], counts, ["nes", "xbox"], listed), ["nes", "xbox", "psx", "odyssey", "x1"]);
  });

  it("remembers a platform played for a month, with one write an hour", async () => {
    const host = new MemoryHost();
    let writes = 0;
    const put = host.kv.put.bind(host.kv);
    host.kv.put = (key: string, value: string) => {
      writes += 1;
      return put(key, value);
    };
    const t = 1_800_000_000_000;
    await notePlayed(host.kv, "xbox", t);
    await notePlayed(host.kv, "xbox", t + 60_000);
    await notePlayed(host.kv, "psx", t + 120_000);
    assert.equal(writes, 2, "a second download within the hour writes nothing");
    assert.deepEqual(await playedSlugs(host.kv, t + 180_000), ["psx", "xbox"]);
    assert.deepEqual(await playedSlugs(host.kv, t + PLAYED_FOR_MS + 60_000), ["psx"]);
  });
});

describe("the model step while set indexes are due", () => {
  it("waits, so the index phase after it gets the slice", async () => {
    const { indexesDue, INDEXES_DUE_KEY } = await import("../src/intake/maintain.ts");
    const host = startedHost();
    assert.equal(await indexesDue(host), false, "nothing recorded: the model may run");
    await host.kv.put(INDEXES_DUE_KEY, "72");
    assert.equal(await indexesDue(host), true);
    await host.kv.put(INDEXES_DUE_KEY, "0");
    assert.equal(await indexesDue(host), false);
  });
});

describe("the owner's language model in a maintenance slice", () => {
  /**
   * A host with a model that counts its calls, and a clock on which the slice's earlier phases took
   * `spentMs`: the gate is checked against a real 20 s slice, which a gate of the full call time and
   * a second never fitted (measured live, 2026-11-30).
   */
  function setup(spentMs: number, settings: Record<string, unknown> = {}): { host: MemoryHost; calls: () => number; now: () => number } {
    const host = startedHost();
    let calls = 0;
    (host as unknown as { ai: unknown }).ai = {
      complete: async () => {
        calls += 1;
        return { text: JSON.stringify({ games: [] }) };
      },
    };
    host.settings.get = () => ({ ...settings });
    const start = Date.parse("2026-11-30T12:00:00Z");
    let first = true;
    const now = (): number => {
      if (first) {
        first = false;
        return start;
      }
      return start + spentMs;
    };
    return { host, calls: () => calls, now };
  }

  it("asks the model once in a default slice whose earlier phases took a few seconds", async () => {
    const { host, calls, now } = setup(3_000);
    await maintain(host, { sources: [], now });
    assert.equal(calls(), 1);
  });

  it("does not ask with the daily limit at 0, or with too little of the slice left", async () => {
    const off = setup(3_000, { aiCallsPerDay: 0 });
    await maintain(off.host, { sources: [], now: off.now });
    assert.equal(off.calls(), 0, "0 turns routine calls off");
    const late = setup(5_000);
    const slice = await maintain(late.host, { sources: [], now: late.now });
    assert.equal(late.calls(), 0, "15 s left is less than a call needs");
    assert.deepEqual(nextMaintainSlice(slice, { slices: 1 }), { slices: 2, idle: 1 }, "the job goes on for the list it left");
    assert.equal(nextMaintainSlice(await maintain(off.host, { sources: [], now: off.now }), { slices: 1 }), null, "but not with requests off");
  });

  it("fills the lists one slice after another, then asks an old one again only as the day's limit is spread", async () => {
    const { host, calls } = setup(0);
    let clock = Date.parse("2026-11-30T12:00:00Z");
    const slice = async (settings = {}): Promise<boolean> => {
      host.settings.get = () => settings;
      clock += 10_000;
      return (await maintain(host, { sources: [], now: () => clock })).worked;
    };
    const worked: boolean[] = [];
    for (let i = 0; i < 12; i += 1) worked.push(await slice());
    assert.equal(calls(), 10, "the ten ready-made collections, in two minutes");
    assert.deepEqual(worked, [...Array(9).fill(true), false, false, false], "the job goes on until the last is filled");
    clock += 31 * 24 * 60 * 60 * 1000;
    assert.equal(await slice(), false);
    await slice();
    assert.equal(calls(), 11, "a month on: one, and the next not yet");
  });

  it("fills no more in a day than the owner's limit", async () => {
    const { host, calls } = setup(0, { aiCallsPerDay: 3 });
    let clock = Date.parse("2026-11-30T12:00:00Z");
    for (let i = 0; i < 6; i += 1) await maintain(host, { sources: [], now: () => (clock += 100) });
    assert.equal(calls(), 3);
  });

  it("fills none while a platform is still to be imported", async () => {
    const { host, calls } = setup(0);
    const clock = Date.parse("2026-11-30T12:00:00Z");
    await maintain(host, { sources: [pinned("gb")], prebuilt: null, now: () => clock });
    assert.equal(calls(), 0);
  });
});

describe("before the owner presses Build", () => {
  it("builds nothing on a new install, and says it is waiting for the owner", async () => {
    const host = new MemoryHost();
    const summary = await maintain(host, { sources: [pinned("gb")], prebuilt: null });
    assert.equal(summary.ingested, 0);
    assert.equal(summary.worked, false);
    assert.match(summary.progress, /Press Build the catalogue/);
  });
});

describe("a re-import inside a slice", () => {
  // Live, 2026-12-18: `re-import 16.9 s (turbografx-cd)` in a 20 s slice, of which the import (the built
  // catalogue's platform) took about 4 s and its publish's 1G1R 12.2 s, one 1,000-game piece run whole
  // against a 3 s deadline; 3DS's re-import took 128.2 s.
  const GAMES = 1_200;
  const many = (() => {
    const lines = [`<softwarelist name="x" description="Test">`];
    for (let n = 1; n <= GAMES; n += 1) {
      const region = n % 2 === 0 ? "USA" : "Japan";
      const sha1 = n.toString(16).padStart(40, "0");
      lines.push(
        `<software name="g${n}"><description>Game ${Math.ceil(n / 2)} (${region})</description><part name="cart"><dataarea name="rom">` +
          `<rom name="g${n}.bin" size="${1024 + n}" crc="${n.toString(16).padStart(8, "0")}" sha1="${sha1}"/></dataarea></part></software>`,
      );
    }
    lines.push("</softwarelist>");
    return lines.join("\n");
  })();

  it("publishes in steps that end with the slice, not one piece past it", async () => {
    const host = startedHost({ network: { [GB.url]: { bytes: utf8Encode(many), contentType: "application/xml" } } });
    host.settings.get = () => ({ oneGameOneRomEnabled: true, oneGameOneRomRegionOrder: "USA" });
    const settle = { sources: [GB], prebuilt: null, buildIndex: false, cloneLists: false } as const;
    for (let tick = 0; tick < 20 && (await maintain(host, settle)).pending > 0; tick += 1);
    const store = new IndexStore(host.kv, host);
    const meta = (await store.platform(GB.slug))!;
    assert.equal(meta.games, GAMES);
    // An older import format: the next slice re-imports the platform, then publishes it.
    const { format: _dropped, ...older } = meta;
    await host.kv.put(`${KEY_PREFIX}:${GB.slug}:meta`, JSON.stringify(older));
    // What preparing a game for Ether cost when it was last published, as the install had measured.
    await host.kv.put(`pubplan:v1:${GB.slug}:ms`, "12");

    // The slice's clock: the import costs 12 s (the source read), and reading games 12 ms a game's bytes,
    // about what TurboGrafx-CD's cost live.
    let t = 0;
    const now = () => t;
    const bytesPerGame = meta.blob.games.reduce((sum, [, length]) => sum + length, 0) / GAMES;
    const fetch = host.http.fetch.bind(host.http);
    host.http.fetch = (request) => {
      if (request.url === GB.url && request.method !== "HEAD") t += 12_000;
      return fetch(request);
    };
    const read = host.cache.read.bind(host.cache);
    (host.cache as { read: unknown }).read = (ref: string, range: { offset: number; length: number }) => {
      const out = read(ref, range) as Uint8Array;
      // The platform's games, as the plan reads them; the source the import reads is the fetch's cost.
      if (ref === meta.blob.ref) t += (out.length / bytesPerGame) * 12;
      return out;
    };
    // 10 s of the slice left when the re-import starts, as TurboGrafx-CD's had after the early index.
    const slice = await maintain(host, { ...settle, now, budgetMs: 10_000 });
    assert.equal(slice.refreshed, 1, "re-imported");
    assert.ok(t <= 10_000, `the slice ends within its budget: ${Math.round(t)} ms`);
    assert.match(slice.detail, /Imported 1 platform again for a newer import format/);
  });
});
