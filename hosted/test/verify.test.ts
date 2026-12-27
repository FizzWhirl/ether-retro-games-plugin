// Verify before serve.
//
// The three tests that matter are the refusals, because the failure mode this
// module prevents is silent: a candidate that is merely *close* gets served, and
// nobody can tell. So each refusal is pinned here, along with the one positive that
// proves a verified download produces a source naming the blob the host stored
// rather than a URL that would download it a second time.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { crc32, sha1, sha256 } from "../src/testing/digest.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { acquire, matches, unverifiable, type Expected } from "../src/sources/verify.ts";
import { acceptedSha1s } from "../src/sources/declared.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

const ROM = utf8Encode("a fake ROM, but stable bytes");
const URL_GOOD = "https://provider.test/game.bin";
const URL_BAD = "https://provider.test/other.bin";

function store(network: Record<string, { bytes: Uint8Array }> = {}) {
  const host = new MemoryHost({ network });
  return { host, blobs: new BlobStore(host, LIBRARY_KEY) };
}

const EXPECTED: Expected = { sha1: sha1(ROM), crc32: crc32(ROM), size: ROM.length };

describe("the comparison", () => {
  const actual = { sha1: "a".repeat(40), crc32: "11111111", size: 1024 };

  it("trusts sha1 and ignores the rest when sha1 is present", () => {
    assert.equal(matches({ sha1: "A".repeat(40), crc32: "ffffffff", size: 1 }, actual), true);
    assert.equal(matches({ sha1: "b".repeat(40), crc32: "11111111", size: 1024 }, actual), false);
  });

  it("needs the size to agree before accepting a crc32, because crc32 collides", () => {
    assert.equal(matches({ sha1: "", crc32: "11111111", size: 1024 }, actual), true);
    assert.equal(matches({ sha1: "", crc32: "11111111", size: 999 }, actual), false);
    assert.equal(matches({ sha1: "", crc32: "11111111", size: null }, actual), false);
  });

  it("never treats an empty expectation as a pass", () => {
    assert.equal(matches({ sha1: "", crc32: "", size: 1024 }, actual), false);
    assert.equal(matches({ sha1: "", crc32: "", size: null }, actual), false);
  });

  it("says why a record cannot be verified at all", () => {
    assert.equal(unverifiable({ sha1: "a".repeat(40), crc32: "", size: null }), null);
    assert.match(unverifiable({ sha1: "", crc32: "", size: 1 }) ?? "", /no digest/);
    assert.match(unverifiable({ sha1: "", crc32: "11111111", size: null }) ?? "", /no size/);
  });
});

describe("acquire", () => {
  it("serves the cached blob, not a URL that would download it again", async () => {
    const { blobs, host } = store({ [URL_GOOD]: { bytes: ROM } });
    const verdict = await acquire(blobs, EXPECTED, URL_GOOD, { name: "game.bin", mime: "application/octet-stream" });

    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;

    // The whole point: `blobRef` is the fast path in kindstream.Open, so Ether
    // serves bytes already in the cache. A `url` here would mean two downloads.
    assert.equal(verdict.source.pattern, "download");
    assert.equal(verdict.source.url, undefined);
    assert.equal(verdict.source.blobRef, `blob:${sha256(ROM)}`);
    assert.equal(verdict.source.size, ROM.length);
    assert.equal(host.cached.length, 1, "one download, not two");
    assert.ok(host.blob(verdict.source.blobRef!), "the blob is really in the cache");
  });

  it("rejects a download whose bytes are not the catalogued file, and keeps the digests", async () => {
    const { blobs } = store({ [URL_BAD]: { bytes: utf8Encode("a different file") } });
    const verdict = await acquire(blobs, EXPECTED, URL_BAD, { name: "game.bin" });

    assert.equal(verdict.ok, false);
    if (verdict.ok) return;
    assert.match(verdict.reason, /not the catalogued file/);
    // The digests survive the rejection: they are what an owner needs to work out
    // whether the catalogue or the provider is wrong.
    assert.ok(verdict.digests);
    assert.notEqual(verdict.digests?.sha1, EXPECTED.sha1);
  });

  it("refuses to serve a record with nothing to verify against", async () => {
    const { blobs, host } = store({ [URL_GOOD]: { bytes: ROM } });
    const verdict = await acquire(blobs, { sha1: "", crc32: "", size: ROM.length }, URL_GOOD, { name: "game.bin" });

    assert.equal(verdict.ok, false);
    // Not even downloaded: there is no point spending the host call.
    assert.equal(host.cached.length, 0);
  });

  it("reports a failed download as a rejection rather than throwing", async () => {
    const { blobs } = store({});
    const verdict = await acquire(blobs, EXPECTED, "https://provider.test/missing.bin", { name: "game.bin" });
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.reason, /404/);
  });
});

describe("a file two dump groups checksum differently", () => {
  it("matches a copy of either dump, and nothing else", () => {
    const expected: Expected = { sha1: "77273152a9b3b63e9255e478c796b852b1b0a5f7", crc32: "", size: 900923392, alt: ["DC5EE536820C059DDFE700AA8FB20C4F18BF9F3A"] };
    assert.deepEqual(acceptedSha1s(expected), ["77273152a9b3b63e9255e478c796b852b1b0a5f7", "dc5ee536820c059ddfe700aa8fb20c4f18bf9f3a"]);
    assert.equal(matches(expected, { sha1: "dc5ee536820c059ddfe700aa8fb20c4f18bf9f3a", crc32: "", size: 900923392 }), true);
    assert.equal(matches(expected, { sha1: "77273152a9b3b63e9255e478c796b852b1b0a5f7", crc32: "", size: 900923392 }), true);
    assert.equal(matches(expected, { sha1: "1".repeat(40), crc32: "", size: 900923392 }), false);
  });
});
