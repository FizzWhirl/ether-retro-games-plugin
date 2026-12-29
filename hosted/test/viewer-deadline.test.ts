// A playback resolve never runs past its deadline.
//
// A call that overruns its deadline answers nothing, and a resolve that times out leaves the client
// with a failed play (on the host this was measured on, it also counted as a crash). The resolver's `deadlineAt` checks run *between* host calls, so what keeps a
// playback call inside five seconds is that a host call is not *started* unless the time left
// covers a conservative estimate of it — and a download, whose cost is the network's, is never
// started at all. Measured live before this: a single-file game whose verified blob had been
// evicted fell through to the index tier, fetched an archive inside the playback call, overran
// every time, and Ether disabled the plugin.
//
// Each test makes one host call slow and checks the resolve answers `pending` quickly instead of
// waiting on it.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { configure, dispatch } from "../src/plugin.ts";
import { answerFromLocal, VIEWER_INDEX_READ_MS } from "../src/intake/resolve.ts";
import { HOST_DEFAULT_CEILINGS } from "../src/limits.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { CollectionIndexer, clearParsedBuckets } from "../src/providers/collections.ts";
import { crc32, zipBuild } from "../src/testing/digest.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { bodyOf } from "./body.ts";
import { quickClock } from "./clock.ts";

const clock = quickClock();

const ROM = utf8Encode("Tronduboy, all 34128 bytes of it");
const SLUG = "arduboy";
/** No SHA-1, so the member is not streamed out of the archive (ADR-0032): the archive is the way to it. */
const PART = { rom: "Tronduboy.hex", sha1: "", crc32: crc32(ROM), size: ROM.length };
const URL = "https://archive.org/download/example-arduboy-set/Tronduboy%20(World).zip";
const REQUEST = { title: "Tronduboy (World)", parts: [PART], platformSlug: SLUG };

/** A host whose index holds a small archive of the item, which the network would serve. */
async function indexed(): Promise<MemoryHost> {
  // A bucket parsed by an earlier test would be answered without the slow read these tests time.
  clearParsedBuckets();
  const zip = zipBuild([{ name: "Tronduboy.hex", data: ROM }]);
  const host = new MemoryHost({ network: { [URL]: { bytes: zip } } });
  await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build(SLUG, [
    { identifier: "example-arduboy-set", files: [{ name: "Tronduboy (World).zip", size: zip.length }] },
  ]);
  return host;
}

/**
 * A promise that settles after `ms`. The timer is not unref'd: an awaited unref'd timer leaves Node 22's
 * test runner an empty event loop, and it cancels the test ("Promise resolution is still pending").
 * The slow calls a passing test makes are short; the long ones are asserted never to start.
 */
/** The time a slow host takes. */
const sleep = async (ms: number): Promise<void> => clock.pass(ms);

/** Make `host.http.fetchToCache` take `ms` before answering, and count its calls. */
function slowFetch(host: MemoryHost, ms: number): { calls: number } {
  const seen = { calls: 0 };
  const http = host.http as { fetchToCache?: (typeof host.http)["fetchToCache"] };
  const real = http.fetchToCache!.bind(host.http);
  http.fetchToCache = async (request) => {
    seen.calls += 1;
    await sleep(ms);
    return real(request);
  };
  return seen;
}

/** Make `host.cache.open` — how a bucket of the index is read — take `ms`, and count its calls. */
function slowBucketRead(host: MemoryHost, ms: number): { calls: number } {
  const seen = { calls: 0 };
  const cache = host.cache as { open: (typeof host.cache)["open"] };
  const real = cache.open.bind(host.cache);
  cache.open = async (ref) => {
    seen.calls += 1;
    await sleep(ms);
    return real(ref);
  };
  return seen;
}

describe("a playback resolve and a slow host", () => {
  it("answers pending at once, naming prepare-item, rather than wait on a ten-second download", async () => {
    const host = await indexed();
    const fetches = slowFetch(host, 10_000);
    configure({ host });
    const started = Date.now();
    const response = await dispatch({
      method: "POST",
      path: "/ether/v1/kinds/platform/resolve",
      headers: { "X-Ether-Deadline": new Date(Date.now() + 5_000).toISOString() },
      body: { item: { title: "Tronduboy (World)", hints: { platformSlug: SLUG, parts: [PART] } }, partIndex: 0 },
    });
    const answer = bodyOf(response) as { pending?: boolean; job?: string; platformSlug?: string; reasons?: string[] };
    const elapsed = Date.now() - started;

    assert.equal(answer.pending, true);
    assert.equal(answer.job, "/ether/job/prepare-item");
    assert.equal(answer.platformSlug, SLUG);
    // Deferred at the archive, past the index — not for want of buckets.
    assert.match(answer.reasons?.[0] ?? "", /has to be downloaded or checked/);
    assert.equal(fetches.calls, 0, "a playback call never starts a download");
    assert.ok(elapsed < 1_000, `answered in ${elapsed} ms`);
  });

  it("does not start an index read the time left cannot cover", async () => {
    const host = await indexed();
    const reads = slowBucketRead(host, 3_000);
    const started = Date.now();
    // Less than one index read's estimate, after the reserve.
    const answer = await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), REQUEST, { budgetMs: VIEWER_INDEX_READ_MS });
    const elapsed = Date.now() - started;

    assert.equal(answer.pending?.platformSlug, SLUG);
    assert.match(answer.reasons[0] ?? "", /too little time left to read the arduboy index/);
    assert.equal(reads.calls, 0, "the bucket read was not started");
    assert.ok(elapsed < 500, `answered in ${elapsed} ms`);
  });

  it("stops between bucket reads once a slow one has spent the budget, and still finishes in time", async () => {
    const host = await indexed();
    const reads = slowBucketRead(host, 600);
    const fetches = slowFetch(host, 10_000);
    const budgetMs = VIEWER_INDEX_READ_MS + 600;
    const started = Date.now();
    const answer = await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), REQUEST, { budgetMs });
    const elapsed = Date.now() - started;

    // One read fits; after it, neither another read nor an archive step does, so it defers.
    assert.equal(answer.pending?.platformSlug, SLUG, answer.reasons.join(" | "));
    assert.equal(reads.calls, 1);
    assert.equal(fetches.calls, 0);
    assert.ok(elapsed < budgetMs, `answered in ${elapsed} ms of ${budgetMs}`);
  });

  it("checks a copy a job already fetched, without downloading it again", async () => {
    const host = await indexed();
    await new BlobStore(host, LIBRARY_KEY).archiveForChecking(URL, "Tronduboy (World).zip");
    const fetches = slowFetch(host, 10_000);
    const answer = await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), REQUEST, { budgetMs: 5_000 });

    assert.equal(answer.pending, undefined, answer.reasons.join(" | "));
    assert.equal(answer.sources[0]?.pattern, "download");
    assert.equal(fetches.calls, 0);
  });
});

describe("a playback resolve that runs out of time before every source was asked", () => {
  it("answers pending, not an empty list, when the release source was skipped for want of time", async () => {
    // The index holds the platform but not this game, so the local tiers finish with nothing; then a
    // slow host call (here the debrid's policy, asked for after them) leaves less than a fetch's
    // worth of time for the release source. An empty reply would reach the client as Ether's
    // `no_source` (409), which Argosy treats as final (ADR-0053); "not asked yet" is a retry.
    const host = await indexed();
    (host as unknown as { sources: unknown }).sources = {
      resolve: async (query: { kind?: string }) => {
        if (query.kind === "debrid") await sleep(3_000);
        return { indexers: [], candidates: [] };
      },
    };
    configure({ host });
    const other = { rom: "Unlisted.hex", sha1: "", crc32: "00000000", size: 12 };
    const response = await dispatch({
      method: "POST",
      path: "/ether/v1/kinds/platform/resolve",
      headers: { "X-Ether-Deadline": new Date(Date.now() + 5_000).toISOString() },
      body: { item: { title: "Unlisted Game (World)", hints: { platformSlug: SLUG, parts: [other] } }, partIndex: 0 },
    });
    const answer = bodyOf(response) as { pending?: boolean; job?: string; sources?: unknown[]; reasons?: string[] };

    assert.equal(answer.pending, true, JSON.stringify(answer));
    assert.equal(answer.job, "/ether/job/prepare-item");
    assert.match((answer.reasons ?? []).join("\n"), /no time left to ask the release source/);
  });
});

describe("a playback resolve with slow indexers", () => {
  it("still asks the release source, because the indexer search leaves it time", async () => {
    // The search is given a time limit and a slow indexer uses all of it. When that limit was the
    // release source's own deadline, the source was never asked: once an empty "no source", and
    // since the out-of-time rule a pending reply on every retry, which a held download would sit
    // through for its whole wait.
    const host = await indexed();
    let searched = 0;
    (host as unknown as { sources: unknown }).sources = {
      resolve: async (query: { kind: string; timeoutMs?: number }) => {
        if (query.kind === "debrid") return { enabled: true, cachedOnly: false };
        if (query.kind === "indexer_search") {
          searched += 1;
          await sleep(query.timeoutMs ?? 0);
          return { candidates: [] };
        }
        return { candidates: [] };
      },
    };
    configure({ host });
    const other = { rom: "Unlisted.hex", sha1: "0123456789abcdef0123456789abcdef01234567", crc32: "00000000", size: 12 };
    const response = await dispatch({
      method: "POST",
      path: "/ether/v1/kinds/platform/resolve",
      headers: { "X-Ether-Deadline": new Date(Date.now() + 5_000).toISOString() },
      body: { item: { title: "Unlisted Game (World)", hints: { platformSlug: SLUG, parts: [other] } }, partIndex: 0 },
    });
    const answer = bodyOf(response) as { pending?: boolean; reasons?: string[] };

    assert.equal(searched, 1, "the indexers were searched");
    assert.match((answer.reasons ?? []).join("\n"), /minerva:/, "and the release source was asked after them");
    assert.equal(answer.pending, undefined, JSON.stringify(answer));
  });
});

describe("an archive no job could download either", () => {
  it("is not answered as pending, so another source gets asked instead of a wait that cannot end", async () => {
    // Measured live, 2026-11-28: Wii's `Alone in the Dark` is a 3.6 GB zip on archive.org, over what
    // a job might fetch then (2 GiB; the owner's download limit now, 8 GiB by default). The play answered "being downloaded now", the job refused
    // it, the next play answered the same, and a held download waited on nothing.
    const host = new MemoryHost();
    await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build(SLUG, [
      { identifier: "example-arduboy-set", files: [{ name: "Tronduboy (World).zip", size: HOST_DEFAULT_CEILINGS.fetchBytes + 1 }] },
    ]);
    const answer = await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), REQUEST, { budgetMs: 5_000 });

    assert.equal(answer.pending, undefined, JSON.stringify(answer));
    assert.match(answer.reasons.join("\n"), /is 8\.00 GiB, more than a job may download \(8\.00 GiB; "Download" under this plugin's Limits in Ether\)/);
  });
});
