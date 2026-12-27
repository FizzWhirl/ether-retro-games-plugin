// A game's first download as fast as it can be (ADR-0067, superseding ADR-0066).
//
// Measured 2026-12-01: a pending resolve still searched the owner's indexers, and a slow indexer held
// it for the whole of Ether's 7.8 s viewer wait before Ether could start the job; the job then
// searched again for 12 to 13 s before it downloaded anything; and a small game was offered whole as
// well as by range, so its first play waited for every byte. Measured again after those fixes: the
// job's download beat the range stream at every size, and the job's indexer search cost more than a
// 32 MiB download, so every file a job may download goes to the job, and one of up to 64 MiB is
// downloaded before the indexers are searched. These tests read what the resolve route tells Ether
// and the order the job route asks the host for things.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { configure, dispatch } from "../src/plugin.ts";
import { rememberVerified } from "../src/intake/resolve.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { CollectionIndexer } from "../src/providers/collections.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { indexerSources } from "../src/providers/indexers.ts";
import { DOWNLOAD_BEFORE_SEARCH_BYTES, downloadsBeforeSearch } from "../src/routes/kinds.ts";
import { forgetArchiveSessions } from "../src/sources/archive-account.ts";
import { rememberRemote } from "../src/sources/remote-streams.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";

const SHA1 = "0123456789abcdef0123456789abcdef01234567";
const MiB = 1024 * 1024;
const SMALL = 8 * MiB;
const SLUG = "gba";
const ROM = "Game (USA).gba";
const URL = "https://archive.org/download/loose-gba/Game%20(USA).gba";

type Answer = { pending?: boolean; job?: string; reasons?: string[]; sources: Array<{ id: string; pattern: string; url?: string; tier?: number }> };

/** The request Ether sends, to the resolve route and (as the job's payload) to `prepare-item`. */
function request(size: number) {
  return { item: { title: "Game (USA)", hints: { platformSlug: SLUG, parts: [{ rom: ROM, sha1: SHA1, crc32: "89abcdef", size }] } }, partIndex: 0 };
}

/**
 * A host whose indexers find one torrent the debrid holds, `size` bytes. `searches` has one entry per
 * search: how many archive.org requests the plugin had made before it.
 */
function indexedHost(size: number, limits: { fetchBytes?: number } = {}): { host: MemoryHost; searches: number[] } {
  const host = new MemoryHost({ limits });
  const searches: number[] = [];
  (host as unknown as { sources: unknown }).sources = {
    resolve: async (query: { kind: string }) => {
      if (query.kind === "indexer_search") {
        searches.push(host.requests.length + host.cached.length);
        return { candidates: [{ title: "Game_USA_GBA", infoHash: "abc123", magnet: "magnet:?xt=urn:btih:abc123", seeders: 3 }] };
      }
      if (query.kind === "release_files") return { candidates: [{ cached: true, files: [{ index: 0, path: "Game_USA_GBA/game.gba", size }] }] };
      return { candidates: [] };
    },
  };
  return { host, searches };
}

async function resolve(host: MemoryHost, size: number): Promise<Answer> {
  configure({ host });
  const response = await dispatch({
    method: "POST",
    path: "/ether/v1/kinds/platform/resolve",
    headers: { "X-Ether-Deadline": new Date(Date.now() + 5_000).toISOString() },
    body: request(size),
  });
  return bodyOf(response) as Answer;
}

async function job(host: MemoryHost, size: number): Promise<{ done?: boolean; progress?: string }> {
  configure({ host });
  const response = await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: request(size) });
  return bodyOf(response) as { done?: boolean; progress?: string };
}

/** Builds `SLUG`'s collection index holding `ROM` loose at `URL`, `size` bytes, with its SHA-1. */
async function indexed(host: MemoryHost, size: number): Promise<void> {
  await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).build(SLUG, [
    { identifier: "loose-gba", files: [{ name: ROM, size, sha1: SHA1 }] },
  ]);
}

/** Remembers `ROM` as proved by archive.org's published SHA-1, at `size` bytes. */
async function proved(host: MemoryHost, size: number): Promise<void> {
  await rememberRemote(host.kv, SHA1, { url: URL, size, identifier: "loose-gba", name: ROM, how: "sha1", at: Date.now() });
}

beforeEach(() => {
  forgetArchiveSessions();
  mock.method(console, "log", () => undefined);
});
afterEach(() => mock.restoreAll());

describe("a pending resolve", () => {
  it("does not search the indexers, so Ether starts the job without waiting on them", async () => {
    const { host, searches } = indexedHost(SMALL);
    const answer = await resolve(host, SMALL);
    assert.equal(answer.pending, true, JSON.stringify(answer));
    assert.equal(answer.job, "/ether/job/prepare-item");
    assert.equal(searches.length, 0, "no indexer search on a pending answer");
  });

  it("still offers a release a job remembered, in place of the wait (ADR-0047)", async () => {
    const { host, searches } = indexedHost(SMALL);
    const listed = await indexerSources(host, { title: "Game (USA)", platformSlug: SLUG, part: { rom: ROM, sha1: SHA1, size: SMALL } }, Date.now() + 10_000, { list: true });
    assert.equal(listed.sources.length, 1, JSON.stringify(listed));
    searches.length = 0;

    const answer = await resolve(host, SMALL);
    assert.deepEqual(answer.sources.map((source) => source.pattern), ["release"], JSON.stringify(answer));
    // A torrent alone keeps `pending` beside it, so archive.org's copy is prepared if the debrid
    // cannot serve it (ADR-0051, ether#853).
    assert.equal(answer.pending, true);
    assert.equal(searches.length, 0, "read from what the job remembered, not searched again");
  });
});

describe("the job for a file of at most DOWNLOAD_BEFORE_SEARCH_BYTES", () => {
  it("covers a download that measured faster than the indexer search it would wait for", () => {
    // Changed by ADR-0067 ("Measured"): the bound was 24 MiB, what the slowest download fetched in the
    // 12 s the search was first measured at. Measured 2026-12-01 at 0.60.12 the search took about 20 s
    // and a 32 MiB download after it 12 to 21 s, and archive.org fetched 64 MiB in 17 to 47 s.
    assert.equal(DOWNLOAD_BEFORE_SEARCH_BYTES, 64 * MiB);
    assert.equal(downloadsBeforeSearch(48 * MiB), true);
    assert.equal(downloadsBeforeSearch(DOWNLOAD_BEFORE_SEARCH_BYTES + 1), false);
    assert.equal(downloadsBeforeSearch(96 * MiB), false);
    assert.equal(downloadsBeforeSearch(null), false, "an unknown size keeps the indexers first");
  });

  it("prepares the file before searching, and searches when it could not be", async () => {
    const { host, searches } = indexedHost(SMALL);
    const progress = await job(host, SMALL);
    assert.equal(progress.done, true, JSON.stringify(progress));
    assert.equal(searches.length, 1, JSON.stringify(progress));
    assert.ok(searches[0]! > 0, "archive.org was asked before the indexers");
  });

  it("downloads a 48 MiB file before searching the indexers", async () => {
    const size = 48 * MiB;
    const { host, searches } = indexedHost(size);
    await indexed(host, size);
    await job(host, size);
    assert.ok(host.cached.some((asked) => asked.url === URL), "the job downloaded archive.org's copy");
    // The memory host has no bytes for it, so the proved stream is what the job leaves, and a copy
    // proved by its digest needs no search; any search there was came after the download.
    assert.ok(searches.every((before) => before > 0), "archive.org was asked before the indexers");
  });

  it("does not search at all when the file was verified", async () => {
    const { host, searches } = indexedHost(SMALL);
    const blob = await new BlobStore(host, LIBRARY_KEY).put(`file:${SHA1}`, new Uint8Array(16));
    await rememberVerified(host.kv, SHA1, { blob, size: SMALL, at: new Date().toISOString() });
    const progress = await job(host, SMALL);
    assert.match(progress.progress ?? "", /^Ready to download\. .*: verified/, JSON.stringify(progress));
    assert.equal(searches.length, 0, JSON.stringify(progress));
  });
});

describe("the job for a larger file", () => {
  it("searches the indexers first, so a release may play while archive.org's copy downloads (ADR-0044)", async () => {
    const size = DOWNLOAD_BEFORE_SEARCH_BYTES + 1;
    const { host, searches } = indexedHost(size);
    await job(host, size);
    assert.deepEqual(searches, [0], "searched before archive.org was asked anything");
  });

  it("searches before downloading a 96 MiB file", async () => {
    const size = 96 * MiB;
    const { host, searches } = indexedHost(size);
    await indexed(host, size);
    await job(host, size);
    assert.deepEqual(searches, [0], "searched before archive.org was asked anything");
    assert.ok(host.cached.some((asked) => asked.url === URL), "then the job downloaded archive.org's copy");
  });
});

describe("a small remote file proved by a published digest", () => {
  // Changed by ADR-0067 ("Measured"): a file of 8 MiB or less was answered as its range stream. The
  // clients wait for the whole file, and measured 2026-12-01 the job's download beat the stream at
  // every size (4 MiB streamed in 7.7 s; 16 MiB fetched in 6.5 to 16 s), and caches it for a repeat.
  it("is answered pending and downloaded by the job, not streamed", async () => {
    const size = 2 * MiB;
    const host = new MemoryHost();
    await indexed(host, size);
    const answer = await resolve(host, size);
    assert.deepEqual(answer.sources, [], JSON.stringify(answer));
    assert.equal(answer.pending, true);
    assert.equal(answer.job, "/ether/job/prepare-item");

    await job(host, size);
    assert.ok(host.cached.some((asked) => asked.url === URL), "the job downloaded it");
  });

  it("is answered pending when a job proved it earlier, rather than streamed", async () => {
    const host = new MemoryHost();
    await proved(host, 2 * MiB);
    const answer = await resolve(host, 2 * MiB);
    assert.deepEqual(answer.sources, [], JSON.stringify(answer));
    assert.equal(answer.pending, true);
  });
});

describe("a remote file over the owner's download limit", () => {
  it("is still answered as its range stream", async () => {
    const host = new MemoryHost({ limits: { fetchBytes: MiB } });
    await proved(host, 2 * MiB);
    const answer = await resolve(host, 2 * MiB);
    assert.deepEqual(answer.sources.map((source) => [source.pattern, source.tier]), [["range", undefined]], JSON.stringify(answer));
    assert.equal(answer.sources[0]!.url, URL);
  });

  it("races the debrid's copy in one tier with archive.org's stream (ADR-0050)", async () => {
    // Was shown on an 8 MiB file, which streamed then; now only a file the job may not download does.
    const { host } = indexedHost(2 * MiB, { fetchBytes: MiB });
    await indexerSources(host, { title: "Game (USA)", platformSlug: SLUG, part: { rom: ROM, sha1: SHA1, size: 2 * MiB } }, Date.now() + 10_000, { list: true });
    await proved(host, 2 * MiB);
    const answer = await resolve(host, 2 * MiB);
    assert.deepEqual(answer.sources.map((source) => [source.pattern, source.tier]), [["range", 0], ["release", 0]], JSON.stringify(answer));
  });
});
