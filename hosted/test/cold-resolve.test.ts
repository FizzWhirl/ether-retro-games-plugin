// A cold request has to play, without a prefetch having run.
//
// The design this replaced: `resolve` could only answer from a warm cache, so nothing played until a
// background sweep had downloaded and verified it. A person searching a game and pressing play is
// the request, and it has to work on a server that has never prefetched anything.
//
// What makes it work, and what this file pins:
//
//   * **A small archive is checked inside the playback call only from a copy already cached**
//     (`answerFromLocal`). It used to be downloaded there too, but a download's cost is the
//     network's, and a playback call that runs past its five seconds answers nothing (measured live
//     on a host that counted it as a crash). A playback call that would have to
//     download defers to `prepare-item`, which fetches and verifies; a copy a job fetched within
//     the hour is checked in place, and the answer is a digest-proven blob.
//   * **A large archive that cannot be streamed is deferred to a job**, which downloads and verifies
//     it. It used to be handed to Ether as a remote container to stream unverified; measured on a
//     215 MB 3DO set that resolved in 43 ms and then failed at play time, because a compressed member
//     makes Ether cache the whole volume inside kind-media's 30 s (ether#573). No path streams an
//     index entry unverified any more: a member Ether streams declares the catalogue's digests
//     (ADR-0032), and only from a ZIP or RAR, or a 7z small enough to fetch whole.
//
// What is deliberately *not* here: any dependency on a prior job. Each test resolves an item with a
// cold KV apart from the index itself.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { answerFromLocal, resolveItem } from "../src/intake/resolve.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { CollectionIndexer } from "../src/providers/collections.ts";
import { crc32, zipBuild } from "../src/testing/digest.ts";
import type { ArchiveOrgProvider } from "../src/providers/archiveorg.ts";

const ROM = utf8Encode("Tronduboy, all 34128 bytes of it");
const SLUG = "arduboy";
const PART = { rom: "Tronduboy.hex", sha1: sha1Hex(ROM), crc32: "00000000", size: ROM.length };

/** A provider that finds nothing, so every answer comes from the index. */
const nothing = {
  candidates: async () => [],
  verified: async () => null,
  wrappers: async () => [],
} as unknown as ArchiveOrgProvider;

/**
 * A host whose collection index holds one archive of the given size.
 *
 * Built through `CollectionIndexer.build`, not written by hand, because a real index also carries
 * the per-key **buckets** a playback request reads. A hand-written index would silently send every
 * test down the no-buckets deferral instead of the tier under test — which is exactly what happened
 * the first time this helper was written.
 */
async function indexed(
  archiveSize: number,
  network: Record<string, { bytes: Uint8Array }> = {},
  name = "Tronduboy (World).zip",
): Promise<MemoryHost> {
  const host = new MemoryHost({ network });
  const blobs = new BlobStore(host, LIBRARY_KEY);
  await new CollectionIndexer(host.kv, { blobs }).build(SLUG, [
    { identifier: "example-arduboy-set", files: [{ name, size: archiveSize }] },
  ]);
  return host;
}

describe("a cold resolve, with nothing prefetched", () => {
  it("does not stream an archive too big to check; it says so and moves on", async () => {
    // 400 MB is a disc image. A caller with a finite download limit and no way to defer gets a
    // reason and the later tiers, never an unverified stream out of the index.
    const host = await indexed(400 * 1024 * 1024);
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), nothing, {
      title: "Tronduboy (World)",
      parts: [PART],
      platformSlug: SLUG,
    }, { downloadLimit: 32 * 1024 * 1024 });
    assert.equal(answer.sources.some((source) => source.pattern === "container"), false);
    assert.ok(answer.reasons.some((reason) => /is 400\.0 MiB, over the [\d.]+ MiB this call may download and hash/.test(reason)), answer.reasons.join(" | "));
    assert.equal(host.cached.length, 0, "nothing that large is downloaded on a bounded call");
  });

  it("defers a large archive rather than promising a stream the host cannot deliver", async () => {
    // Measured on a 215 MB 3DO set: the remote-container source resolved in 43 ms and then failed at
    // play time, because a compressed member makes Ether cache the whole volume inside kind-media's
    // 30 s (ether#573). A solid 7z is fetched whole before a member is read, so a large one is not
    // streamed; a viewer call that may defer hands the work to a job instead.
    const host = await indexed(400 * 1024 * 1024, {}, "Tronduboy (World).7z");
    const answer = await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), {
      title: "Tronduboy (World)",
      parts: [PART],
      platformSlug: SLUG,
    }, { budgetMs: 5_000 });

    assert.equal(answer.sources.length, 0);
    assert.equal(answer.pending?.platformSlug, SLUG);
    assert.ok(answer.reasons.some((reason) => /downloaded and verified now/.test(reason)));
  });

  it("never streams a small archive whose digest came back wrong", async () => {
    // A small archive **is** downloaded and checked. When the member's digest is not the
    // catalogue's, it is a wrong dump, which must never be streamed.
    const host = await indexed(64 * 1024, {
      "https://archive.org/download/example-arduboy-set/Tronduboy%20(World).zip": {
        bytes: utf8Encode("not a zip at all"),
      },
    });
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), nothing, {
      title: "Tronduboy (World)",
      parts: [PART],
      platformSlug: SLUG,
    });
    assert.equal(
      answer.sources.some((source) => source.pattern === "container"),
      false,
      "a checked-and-wrong archive must not fall through to remote streaming",
    );
  });
});

describe("playback's download allowance follows its budget", () => {
  it("defers a 1 MiB archive at one second; at five, checks a copy a job fetched but never downloads one", async () => {
    // At one second (512 KiB allowance) the archive is over the allowance; at five (2.5 MiB) it is
    // under it, but a playback call still does not download: only a copy fetched within the hour is
    // checked here. A part with no SHA-1 is not streamed out of the archive (ADR-0032), so the
    // archive is the only way to it.
    const url = "https://archive.org/download/example-arduboy-set/Tronduboy%20(World).zip";
    const host = await indexed(1024 * 1024, {
      [url]: { bytes: zipBuild([{ name: "Tronduboy.hex", data: ROM }]) },
    });
    const request = { title: "Tronduboy (World)", parts: [{ ...PART, sha1: "", crc32: crc32(ROM) }], platformSlug: SLUG };

    const tight = await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), request, { budgetMs: 1_000 });
    assert.equal(tight.pending?.platformSlug, SLUG);

    const cold = await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), request, { budgetMs: 5_000 });
    assert.equal(cold.pending?.platformSlug, SLUG, "a download is a job's work at any budget");
    assert.equal(host.cached.length, 0, "and the playback call did not start one");

    // What `prepare-item` leaves behind when it checks this archive: a recent copy in the cache.
    await new BlobStore(host, LIBRARY_KEY).archiveForChecking(url, "Tronduboy (World).zip");
    const warm = await answerFromLocal(host, new BlobStore(host, LIBRARY_KEY), request, { budgetMs: 5_000 });
    assert.equal(warm.pending, undefined, warm.reasons.join(" | "));
    assert.equal(warm.sources[0]?.pattern, "download", "a digest-proven member blob");
    assert.equal(host.cached.length, 1, "checked from the job's copy, not downloaded again");
  });
});
