// A Build shared with maintenance: two platforms at once, never the same one twice (ADR-0022).
//
// What must hold, and what each test pins:
//
//   * two jobs never import or publish one platform at the same moment (platform claims);
//   * the Build's own job and the maintenance job together finish every platform, each exactly once;
//   * when two platforms finish together, the shared records — the index meta, the ingest progress —
//     hold both, and no game id is held by two platforms;
//   * a play is still admitted while both jobs hold their seats.
//
// Concurrency here is `Promise.all` over a KV that yields at random between calls (`interleaved-kv`),
// which is how calls in two Ether instances interleave their KV reads and writes.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { labelOf } from "../src/sources/platform-label.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { bestSellingFirst } from "../src/sources/platform-order.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { Ingest, ONE_FILE_PER_GAME, SIGNATURE_PINNED } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { catalogueTools } from "../src/routes/jobs.ts";
import { acquireLease, PRIORITY } from "../src/intake/lease.ts";
import { platformId } from "../src/sources/ids.ts";
import {
  BUILD_RUN_KEY,
  activeRun,
  claimPlatform,
  indexClaim,
  touchRun,
} from "../src/intake/build-run.ts";
import type { Host } from "../src/host.ts";
import { interleaved } from "./interleaved-kv.ts";

/** The platforms in the order a Build takes them. */
const ALL = bestSellingFirst(PINNED_PLATFORMS.filter((platform) => platform.url !== null));

/**
 * Two titles whose ids collide across the first two platforms: the same 31-bit hash, found by search.
 * Imported one after the other, the second takes a suffix; imported at once, each reserves only what
 * the other held before, so without the re-check both would keep the base.
 */
const [FIRST, SECOND] = [ALL[0]!, ALL[1]!];
const CLASH = { [FIRST.slug]: "alpha 1h85sx2", [SECOND.slug]: "beta 2ko4k4" } as Record<string, string>;

/** Enough platforms with games that both jobs get some of them. */
const SERVED = 20;

/** A Hasheous-shaped dump: one game document per member, with distinct hashes per title. */
function dumpZip(titles: readonly string[], salt: string): Uint8Array {
  return zipBuild(
    titles.map((title, index) => {
      const hex = (index + 1).toString(16).padStart(8, "0");
      const game = {
        Name: title,
        Attributes: [
          {
            attributeName: "ROMs",
            Value: [{ Name: `${title}.bin`, Size: 1024 + index, Crc: hex, Sha1: `${salt}${hex}`.padEnd(40, "0"), SignatureSource: "NoIntros" }],
          },
        ],
      };
      return { name: `${title} (${index + 1}).json`, data: utf8Encode(JSON.stringify(game)) };
    }),
  );
}

const SOFTLIST = (slug: string): string => `<softwarelist name="x" description="Test">
<software name="${slug} One (USA)"><description>${slug} One</description><part name="cart"><dataarea name="rom">
<rom name="one.bin" size="1024" crc="11111111" sha1="${"a".repeat(40)}"/>
</dataarea></part></software>
</softwarelist>`;

/** A host serving the first `count` platforms, each with a few games; the rest fail to download. */
function servingHost(count: number): MemoryHost {
  const network: Record<string, { bytes: Uint8Array; contentType?: string }> = {};
  ALL.slice(0, count).forEach((target, index) => {
    const titles = [CLASH[target.slug] ?? `${target.slug} zero`, `${target.slug} one`, `${target.slug} two`];
    network[target.url!] =
      target.format === "zip"
        ? { bytes: dumpZip(titles, (index + 10).toString(16)), contentType: "application/zip" }
        : { bytes: utf8Encode(SOFTLIST(target.slug)), contentType: "application/xml" };
  });
  return new MemoryHost({ network });
}

/** The same host seen through an interleaving KV, as a second Ether instance would see it. */
function through(host: MemoryHost, seed: number): Host {
  const view = Object.create(host) as Host;
  Object.defineProperty(view, "kv", { value: interleaved(host.kv, seed) });
  return view;
}

/** Track every import in flight; a second import of a platform already in flight is a violation. */
function watchImports(): { inFlight: Set<string>; violations: string[]; maxAtOnce: number; counts: Map<string, number>; restore: () => void } {
  const original = Ingest.prototype.platform;
  const watch = { inFlight: new Set<string>(), violations: [] as string[], maxAtOnce: 0, counts: new Map<string, number>(), restore: () => {} };
  Ingest.prototype.platform = async function (this: Ingest, slug: string) {
    if (watch.inFlight.has(slug)) watch.violations.push(slug);
    watch.inFlight.add(slug);
    watch.maxAtOnce = Math.max(watch.maxAtOnce, watch.inFlight.size);
    watch.counts.set(slug, (watch.counts.get(slug) ?? 0) + 1);
    try {
      return await original.call(this, slug);
    } finally {
      watch.inFlight.delete(slug);
    }
  };
  watch.restore = () => {
    Ingest.prototype.platform = original;
  };
  return watch;
}

async function job(path: string, body: unknown = {}): Promise<{ done?: boolean; continueInMs?: number; continuation?: Record<string, unknown>; progress?: string; detail?: string }> {
  const response = await dispatch({ method: "POST", path, body });
  assert.equal(response.status, 200, `${path}: ${JSON.stringify(response.body)}`);
  return response.body as never;
}

/** A platform's console name, as a pattern: some hold brackets. */
const escaped = (slug: string): string => labelOf(slug).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("platform claims", () => {
  it("are found as the clash test expects: the two titles share an id", () => {
    assert.equal(platformId(`${FIRST.slug}|${CLASH[FIRST.slug]}`), platformId(`${SECOND.slug}|${CLASH[SECOND.slug]}`));
  });

  it("never let two jobs hold one platform, however their KV calls interleave", async () => {
    let contested = 0;
    for (let trial = 0; trial < 300; trial += 1) {
      const host = new MemoryHost();
      const [build, maintain] = await Promise.all([
        claimPlatform(interleaved(host.kv, trial), "3do", "build"),
        claimPlatform(interleaved(host.kv, trial + 7919), "3do", "maintain"),
      ]);
      assert.ok(build === null || maintain === null, `trial ${trial}: both jobs hold 3do`);
      if (build === null && maintain === null) contested += 1;
    }
    // Both backing off is the price of no compare-and-swap; it must be the exception.
    assert.ok(contested < 150, `${contested} of 300 races left the platform unclaimed`);
  });

  it("refuse another job until released, and let a job retake its own", async () => {
    const host = new MemoryHost();
    const first = await claimPlatform(host.kv, "3do", "build");
    assert.ok(first);
    assert.equal(await claimPlatform(host.kv, "3do", "maintain"), null);
    assert.ok(await claimPlatform(host.kv, "3ds", "maintain"), "another platform is free");
    assert.ok(await claimPlatform(host.kv, "3do", "build"), "a killed call's claim never blocks its own job");
    let clock = Date.now();
    assert.ok(await claimPlatform(host.kv, "gba", "build", { ttlMs: 1_000, now: () => clock }));
    clock += 2_000;
    assert.ok(await claimPlatform(host.kv, "gba", "maintain", { now: () => clock }), "an abandoned claim is taken over");
  });
});

describe("two platforms finishing together", () => {
  it("keep the index meta, the ingest progress and the id space consistent", async (t) => {
    // The clock stands still within a trial: a fast runner stamps an import's two writes alike.
    let clock = Date.now();
    t.mock.method(Date, "now", () => clock);
    for (let trial = 0; trial < 60; trial += 1) {
      clock += 60_000;
      const host = servingHost(2);
      const a = catalogueTools(through(host, trial));
      const b = catalogueTools(through(host, trial + 101));
      const [stepA, stepB] = await Promise.all([a.ingest.platform(FIRST.slug), b.ingest.platform(SECOND.slug)]);
      assert.equal(stepA.state, "ingested");
      assert.equal(stepB.state, "ingested");

      const store = new IndexStore(host.kv, host);
      const meta = await store.meta();
      assert.ok(meta.platforms[FIRST.slug] && meta.platforms[SECOND.slug], `trial ${trial}: index meta lost a platform`);
      const status = await a.ingest.status();
      assert.equal(status.platforms[FIRST.slug]?.state, "ingested", `trial ${trial}: progress lost ${FIRST.slug}`);
      assert.equal(status.platforms[SECOND.slug]?.state, "ingested", `trial ${trial}: progress lost ${SECOND.slug}`);
      assert.equal(status.done, 2);

      const first = new Set(await store.ids(FIRST.slug));
      const second = await store.ids(SECOND.slug);
      assert.equal(first.size, 3);
      assert.equal(second.length, 3);
      assert.deepEqual(second.filter((id) => first.has(id)), [], `trial ${trial}: an id is held by both platforms`);
      for (const id of second) assert.equal((await store.locate(id))?.slug, SECOND.slug);
    }
  });
});

describe("the index's shared record", () => {
  function written(slug: string, firstId: number): Parameters<IndexStore["writePlatform"]> {
    const games = [0, 1].map((at) => ({
      id: firstId + at,
      title: `${slug} ${at}`,
      parts: [{ rom: `${slug} ${at}.bin`, size: 1024, sha1: "", crc32: "", region: "USA", revision: "" }],
    }));
    return [
      { slug, label: slug, games: 2, records: 2, source: { url: `https://example.test/${slug}.xml`, authority: "mame", license: "BSD-3-Clause", header: slug }, rejected: 0 },
      new Uint8Array(0),
      new Uint8Array(0),
      games,
      games.map((game) => game.id),
    ];
  }

  it("can lose a platform when two writes finish together, and reconcile puts it back", async () => {
    let lost = 0;
    for (let trial = 0; trial < 100; trial += 1) {
      const host = new MemoryHost();
      await Promise.all([
        new IndexStore(interleaved(host.kv, trial), host).writePlatform(...written("gb", 100)),
        new IndexStore(interleaved(host.kv, trial + 31), host).writePlatform(...written("gba", 1 << 27)),
      ]);
      const store = new IndexStore(host.kv, host);
      if (Object.keys((await store.meta()).platforms).length < 2) lost += 1;
      await store.reconcile(["gb", "gba", "nes"]);
      assert.deepEqual(Object.keys((await store.meta()).platforms).sort(), ["gb", "gba"], `trial ${trial}`);
      assert.equal((await store.locate(1 << 27))?.slug, "gba");
    }
    // The race is real: without the repair some of these trials would leave a platform unfindable.
    assert.ok(lost > 0, "the interleaving never lost an entry, so this test proves nothing");
  });
});

describe("a Build shared with maintenance", () => {
  it("imports every platform once, two at a time, never one platform twice at once", async () => {
    const host = servingHost(SERVED);
    configure({ host });
    const watch = watchImports();
    try {
      // The Build's first call records the run; maintenance, started by the schedule, joins it.
      let build = await job("/ether/job/build-catalogue");
      assert.ok(await activeRun(host.kv), "the Build records its run");
      let buildCalls = 1;
      const buildLoop = async (): Promise<void> => {
        while (build.done !== true && buildCalls < 400) {
          build = await job("/ether/job/build-catalogue", { continuation: build.continuation });
          buildCalls += 1;
        }
      };
      let maintainSlices = 0;
      let helped = 0;
      const maintainLoop = async (): Promise<void> => {
        while ((await activeRun(host.kv)) !== null && maintainSlices < 100) {
          const slice = await job("/ether/job/maintain");
          maintainSlices += 1;
          const match = /Imported (\d+) platforms? for the Build/.exec(slice.detail ?? "");
          if (match) helped += Number(match[1]);
        }
      };
      await Promise.all([buildLoop(), maintainLoop()]);

      assert.equal(build.done, true, "the Build finished");
      assert.deepEqual(watch.violations, [], "no platform was imported twice at once");
      assert.ok(watch.maxAtOnce >= 2, "two platforms were imported at once");
      assert.ok(helped > 0, "maintenance took some of the Build's platforms");
      for (const target of ALL) {
        assert.equal(watch.counts.get(target.slug), 1, `${target.slug} imported ${watch.counts.get(target.slug) ?? 0} times`);
      }
      assert.equal(await host.kv.get(BUILD_RUN_KEY), null, "a finished Build ends its run");

      const store = new IndexStore(host.kv, host);
      const meta = await store.meta();
      // The fixture dumps are plain `.bin` records with no signature source, which a platform read one
      // file to a game or pinned to a source rejects; those of the ones served that read a dump as it comes.
      const plain = ALL.slice(0, SERVED).filter((target) => !ONE_FILE_PER_GAME.has(target.slug) && !SIGNATURE_PINNED.has(target.slug));
      for (const target of plain) assert.ok(meta.platforms[target.slug], `${target.slug} is in the index`);
      const seen = new Map<number, string>();
      for (const target of plain) {
        for (const id of await store.ids(target.slug)) {
          assert.equal(seen.get(id), undefined, `id ${id} held by ${seen.get(id)} and ${target.slug}`);
          seen.set(id, target.slug);
        }
      }
    } finally {
      watch.restore();
    }
  });

  it("is helped only while the Build is running", async () => {
    const host = servingHost(1);
    configure({ host });
    // A run whose Build stopped calling: maintenance leaves its platforms to the routine work.
    await touchRun(host.kv, Date.now(), 0, Date.now() - 10 * 60_000);
    assert.equal(await activeRun(host.kv), null);
    const slice = await job("/ether/job/maintain");
    assert.doesNotMatch(slice.detail ?? "", /for the Build/);

    // A new runtime clears the run: the Build was cancelled with the old one.
    await touchRun(host.kv, Date.now());
    await dispatch({ method: "POST", path: "/ether/configure", body: "{}" });
    assert.equal(await activeRun(host.kv), null);
  });

  it("restores its run from the continuation after the record was cleared", async () => {
    const host = servingHost(2);
    configure({ host });
    const first = await job("/ether/job/build-catalogue");
    const run = first.continuation?.run;
    assert.equal(typeof run, "number");
    await host.kv.delete(BUILD_RUN_KEY);
    const second = await job("/ether/job/build-catalogue", { continuation: first.continuation });
    assert.equal((await activeRun(host.kv))?.startedAt, run);
    assert.equal(second.continuation?.run, run);
    assert.ok(Array.isArray(second.continuation?.done) && (second.continuation.done as string[]).length === 2, "it did not start over");
  });

  it("waits, rather than redoing it, when maintenance holds the last platform", async () => {
    const host = servingHost(0);
    configure({ host });
    const done = ALL.slice(0, -1).map((target) => target.slug);
    const last = ALL.slice(-1)[0]!.slug;
    assert.ok(await claimPlatform(host.kv, last, "maintain"));
    const reply = await job("/ether/job/build-catalogue", { continuation: { done, run: Date.now() } });
    assert.notEqual(reply.done, true);
    assert.ok((reply.continueInMs ?? 0) > 0);
    assert.match(reply.progress ?? "", new RegExp(`Importing ${escaped(last)}\\.$`));
  });
});

describe("a Build's set indexes (ADR-0023)", () => {
  it("does not finish while maintenance is still indexing a platform the Build imported", async () => {
    const host = servingHost(1);
    configure({ host });
    const first = await job("/ether/job/build-catalogue");
    const run = first.continuation?.run as number;
    assert.deepEqual(first.continuation?.done, [FIRST.slug]);
    // Maintenance took the new platform's index first.
    assert.ok(await claimPlatform(host.kv, indexClaim(FIRST.slug), "maintain"));
    const all = ALL.map((target) => target.slug);
    const reply = await job("/ether/job/build-catalogue", { continuation: { done: all, run } });
    assert.notEqual(reply.done, true, "a Build that leaves a platform unindexed is not finished");
    assert.ok((reply.continueInMs ?? 0) > 0);
    assert.match(reply.progress ?? "", new RegExp(`Finding copies for ${escaped(FIRST.slug)}\\.$`));
  });

  it("waits for a first publish maintenance holds, and indexes that platform only after", async () => {
    // A new index changes what 1G1R keeps, so the publish it met part-way began again (PlayStation, live).
    const host = servingHost(1);
    configure({ host });
    const upsert = host.kinds.upsert.bind(host.kinds);
    host.kinds.upsert = () => {
      throw new Error("the item store is busy");
    };
    const first = await job("/ether/job/build-catalogue");
    host.kinds.upsert = upsert;
    const token = { ...first.continuation, done: ALL.map((target) => target.slug) };
    const held = await claimPlatform(host.kv, FIRST.slug, "maintain");
    const waiting = await job("/ether/job/build-catalogue", { continuation: token });
    assert.match(waiting.progress ?? "", new RegExp(`Adding the games of ${escaped(FIRST.slug)}\\.$`));
    assert.ok((waiting.continueInMs ?? 0) > 0);
    await held!.release();
    const added = await job("/ether/job/build-catalogue", { continuation: waiting.continuation });
    assert.match(added.progress ?? "", new RegExp(`Adding the games of ${escaped(FIRST.slug)}\\.$`));
    const indexing = await job("/ether/job/build-catalogue", { continuation: added.continuation });
    assert.match(indexing.progress ?? "", new RegExp(`Finding copies for ${escaped(FIRST.slug)}\\.$`));
  });

  it("are built once every platform is imported, in the same order, and before it is done", async () => {
    const host = servingHost(2);
    configure({ host });
    let reply = await job("/ether/job/build-catalogue");
    const progress = [reply.progress ?? ""];
    for (let call = 0; reply.done !== true && call < 200; call += 1) {
      reply = await job("/ether/job/build-catalogue", { continuation: reply.continuation });
      progress.push(reply.progress ?? "");
    }
    const indexing = progress.flatMap((line, at) => (/Finding copies for /.test(line) ? [at] : []));
    assert.equal(indexing[0], ALL.length, "after a call for every platform");
    assert.match(progress[indexing[0]!]!, new RegExp(`Finding copies for ${escaped(FIRST.slug)}\\.$`));
    assert.match(progress[indexing[1]!]!, new RegExp(`Finding copies for ${escaped(SECOND.slug)}\\.$`));
    assert.equal(indexing[indexing.length - 1], progress.length - 2, "then done");
  });
});

describe("a play during a shared Build", () => {
  it("still gets a seat while the Build and maintenance hold theirs", async () => {
    const host = new MemoryHost();
    configure({ host });
    assert.equal((await acquireLease(host.kv, "/ether/job/build-catalogue", 60_000, { priority: PRIORITY.owner })).ok, true);
    assert.equal((await acquireLease(host.kv, "/ether/job/maintain", 60_000)).ok, true);
    const reply = await job("/ether/job/prepare-item", {});
    assert.doesNotMatch(reply.progress ?? "", /Waiting for/, "a play never waits behind work");
    const blocked = await job("/ether/job/index-collections", {});
    assert.match(blocked.progress ?? "", /Waiting for/, "a third work call does");
  });
});
