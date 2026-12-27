// CRC32 in the guest, and verifying a file extracted from a provider's ZIP.
//
// The guest has no crypto module, so a member read out of an archive can only be
// checked with CRC32 — which is why this path is restricted to records whose CRC32
// *and* size are both known. A CRC32 alone is never accepted.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { Crc32, crc32 } from "../src/sources/crc32.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { verifyInArchive } from "../src/sources/verify.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { sha1 } from "../src/testing/digest.ts";

const ROM = utf8Encode("a member that is the catalogued file");
const OTHER = utf8Encode("a lookalike of a different length");
const ZIP_URL = "https://archive.org/download/collection/game.zip";

function store(network: Record<string, { bytes: Uint8Array }>) {
  const host = new MemoryHost({ network });
  return { host, blobs: new BlobStore(host, LIBRARY_KEY) };
}

describe("crc32", () => {
  it("matches the standard check value", () => {
    // The IEEE CRC32 of "123456789" is 0xcbf43926 — the published check value for the
    // algorithm, not something this implementation gets to define.
    assert.equal(crc32(utf8Encode("123456789")), "cbf43926");
  });

  it("is empty-input zero, which is why size must corroborate it", () => {
    assert.equal(crc32(new Uint8Array(0)), "00000000");
  });

  it("gives the same answer fed in pieces as in one go", () => {
    // This is what ranged reads depend on: a member is checksummed in 1 MiB chunks.
    const bytes = utf8Encode("a".repeat(100) + "b".repeat(100));
    const whole = crc32(bytes);
    const runner = new Crc32();
    runner.update(bytes.subarray(0, 37));
    runner.update(bytes.subarray(37, 99));
    runner.update(bytes.subarray(99));
    assert.equal(runner.digest(), whole);
  });

  it("is eight lower-case hex digits, the width a DAT publishes", () => {
    assert.match(crc32(ROM), /^[0-9a-f]{8}$/);
  });
});

describe("verifying a file inside a ZIP", () => {
  const archive = zipBuild([
    { name: "readme.txt", data: utf8Encode("not the game") },
    { name: "nested/game.bin", data: ROM },
  ]);

  it("finds the member by digest, not by name", async () => {
    const { host, blobs } = store({ [ZIP_URL]: { bytes: archive } });
    const verdict = await verifyInArchive(
      blobs,
      { sha1: "", crc32: crc32(ROM), size: ROM.length },
      ZIP_URL,
      { name: "game.zip" },
    );

    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;
    // The catalogue calls it game.bin; the archive calls it nested/game.bin. A name
    // match would have to guess; the digest does not.
    assert.equal(verdict.member, "nested/game.bin");
    assert.equal(verdict.crc32, crc32(ROM));
    // **The source is a `download` naming the member's own blob, not a `container`.**
    //
    // It was a container pointing at the cached archive, which works for a ZIP and only for a ZIP:
    // `kindstream/container.go`'s `ExtractMember` refuses any other format, so a verified member of
    // a 7z or RAR archive would publish and then fail at play time. A blob has no such limitation —
    // it is already the file — so one shape serves every format.
    //
    // Measured before this: a Game Boy game resolved, the blob was in the cache, the digests
    // matched the DAT, and the client got 503 `source_unavailable`.
    assert.equal(verdict.source.pattern, "download");
    assert.equal(verdict.source.container, undefined, "a verified member is not a container");
    assert.ok(verdict.source.blobRef?.startsWith("blob:"), "the source names the member's blob");
    assert.equal(verdict.source.size, ROM.length);

    // The recorded blob is the member, not the archive, with the member's own length — the pair
    // Ether validates (`kindstream: blobRef size %d != declared %d`).
    assert.equal(host.blob(verdict.blob)?.length, ROM.length, "the recorded blob is the member's size");
    assert.deepEqual([...(host.blob(verdict.blob) ?? [])], [...ROM]);
  });

  it("downloads nothing once the call's time is over, and does not call the file wrong", async () => {
    const { host, blobs } = store({ [ZIP_URL]: { bytes: archive } });
    const verdict = await verifyInArchive(
      blobs,
      { sha1: "", crc32: crc32(ROM), size: ROM.length },
      ZIP_URL,
      { name: "game.zip", deadlineAt: Date.now() - 1 },
    );
    assert.equal(verdict.ok, false);
    assert.equal(!verdict.ok && verdict.deferred, true);
    assert.deepEqual(host.requests, []);
  });

  it("refuses when no member matches", async () => {
    const { blobs } = store({ [ZIP_URL]: { bytes: archive } });
    const verdict = await verifyInArchive(
      blobs,
      { sha1: "", crc32: "deadbeef", size: ROM.length },
      ZIP_URL,
      { name: "game.zip" },
    );
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.reason, /nothing inside game\.zip matched/);
  });

  it("refuses a member whose crc32 matches but whose size does not", async () => {
    // The rule that makes a 32-bit checksum usable at all.
    const { blobs } = store({ [ZIP_URL]: { bytes: archive } });
    const verdict = await verifyInArchive(
      blobs,
      { sha1: "", crc32: crc32(ROM), size: ROM.length + 1 },
      ZIP_URL,
      { name: "game.zip" },
    );
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.reason, /no member of \d+ bytes/);
  });

  it("refuses a record with no digest at all, before downloading anything", async () => {
    // **This used to be "no CRC32", and `archive.extract` (ether#548) changed that**: a SHA-1 is
    // checkable host-side now, so a SHA-1-only record is worth a download. What is still hopeless is
    // a record with nothing to compare, and refusing it *before* the download is the part worth
    // keeping — a download is the most expensive thing this path does.
    const { host, blobs } = store({ [ZIP_URL]: { bytes: archive } });
    const verdict = await verifyInArchive(blobs, { sha1: "", crc32: "", size: ROM.length }, ZIP_URL, {
      name: "game.zip",
    });
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.reason, /no CRC32 and size/);
    assert.equal(host.cached.length, 0);
  });

  it("refuses a record with no size, because a crc32 alone is not identity", async () => {
    const { blobs } = store({ [ZIP_URL]: { bytes: archive } });
    const verdict = await verifyInArchive(blobs, { sha1: "", crc32: crc32(ROM), size: null }, ZIP_URL, {
      name: "game.zip",
    });
    assert.equal(verdict.ok, false);
  });

  it("reports an unreadable archive as a rejection rather than throwing", async () => {
    const { blobs } = store({ [ZIP_URL]: { bytes: utf8Encode("this is not a zip") } });
    const verdict = await verifyInArchive(
      blobs,
      { sha1: "", crc32: crc32(ROM), size: ROM.length },
      ZIP_URL,
      { name: "game.zip" },
    );
    assert.equal(verdict.ok, false);
  });

  it("ignores a member of the wrong size without inflating it", async () => {
    const { blobs } = store({
      [ZIP_URL]: {
        bytes: zipBuild([
          { name: "decoy.bin", data: OTHER },
          { name: "game.bin", data: ROM },
        ]),
      },
    });
    const verdict = await verifyInArchive(
      blobs,
      { sha1: "", crc32: crc32(ROM), size: ROM.length },
      ZIP_URL,
      { name: "game.zip" },
    );
    assert.equal(verdict.ok, true);
    if (verdict.ok) assert.equal(verdict.member, "game.bin");
  });
});

describe("a record that publishes SHA-1 and no CRC32", () => {
  // ether#548 (`archive.extract`, v0.3.14) exists for exactly this case: a disc-platform DAT
  // publishes SHA-1 and often no CRC32 at all, and the guest cannot hash a member it reads out.
  const archive = zipBuild([{ name: "game.iso", data: ROM }]);
  const network = { [ZIP_URL]: { bytes: archive } };
  const digest = sha1(ROM);

  it("is verified by hash computed host-side", async () => {
    const { host, blobs } = store(network);
    const verdict = await verifyInArchive(
      blobs,
      { sha1: digest, crc32: "", size: null },
      ZIP_URL,
      { name: "game.zip" },
    );
    assert.ok(verdict.ok, verdict.ok ? "" : verdict.reason);
    assert.equal(verdict.member, "game.iso");
    // The host was asked to extract, rather than the guest reading a megabyte at a time.
    assert.equal(host.extracted.length, 1);
    assert.equal(host.extracted[0]?.name, "game.iso");
  });

  it("rejects a member whose sha1 is not the catalogued one", async () => {
    // The check that makes this trustworthy: an extract that returned a constant would pass the
    // previous test and fail this one.
    const { blobs } = store(network);
    const verdict = await verifyInArchive(
      blobs,
      { sha1: "0".repeat(40), crc32: "", size: null },
      ZIP_URL,
      { name: "game.zip" },
    );
    assert.equal(verdict.ok, false);
    assert.match(verdict.ok ? "" : verdict.reason, /matches sha1/);
  });

  it("still refuses a record with neither digest", async () => {
    const { blobs } = store(network);
    const verdict = await verifyInArchive(blobs, { sha1: "", crc32: "", size: null }, ZIP_URL, {
      name: "game.zip",
    });
    assert.equal(verdict.ok, false);
    assert.match(verdict.ok ? "" : verdict.reason, /no CRC32 and size/);
  });
});

describe("checking a set whose files share a size", () => {
  // A Neo Geo set: nine 512 KiB chips of one size. Measured live, each file took about 90 s while
  // every same-sized member was read into the guest and CRC'd in JavaScript, and the set's archive
  // was downloaded again for every file.
  const chips = Array.from({ length: 9 }, (_, i) => ({ name: `001-c${i + 1}.c${i + 1}`, data: new Uint8Array(4096).fill(i + 1) }));
  const archive = zipBuild(chips);

  it("asks the host to hash the member named like the file, before any other of that size", async () => {
    const { host, blobs } = store({ [ZIP_URL]: { bytes: archive } });
    const last = chips[8]!;
    const verdict = await verifyInArchive(blobs, { sha1: "", crc32: crc32(last.data), size: last.data.length }, ZIP_URL, {
      name: "set.zip",
      member: last.name,
    });
    assert.equal(verdict.ok, true, verdict.ok ? "" : verdict.reason);
    assert.deepEqual(host.extracted.map((entry) => entry.name), [last.name], "one host extract, no guest reads");
    assert.equal(host.archiveCalls.includes("open"), false);
  });

  it("still finds a member named differently, by digest", async () => {
    const { blobs } = store({ [ZIP_URL]: { bytes: archive } });
    const third = chips[2]!;
    const verdict = await verifyInArchive(blobs, { sha1: "", crc32: crc32(third.data), size: third.data.length }, ZIP_URL, {
      name: "set.zip",
      member: "renamed.bin",
    });
    assert.equal(verdict.ok, true);
    if (verdict.ok) assert.equal(verdict.member, third.name);
  });

  it("downloads the archive once for the whole set, within the hour", async () => {
    const { host, blobs } = store({ [ZIP_URL]: { bytes: archive } });
    let clock = 1_000_000;
    const now = () => clock;
    for (let file = 0; file < 3; file += 1) await blobs.archiveForChecking(ZIP_URL, "set.zip", now);
    assert.equal(host.cached.length, 1, "later files reuse the cached archive");
    clock += 61 * 60_000;
    await blobs.archiveForChecking(ZIP_URL, "set.zip", now);
    assert.equal(host.cached.length, 2, "an hour on, it is fetched again");
  });
});

describe("an archive the host cannot decode", () => {
  it("holds nothing this plugin can serve, so it is not prepared again on every play", async () => {
    // Live, 2026-11-25: Lynx `Pong-4-Fun`'s only copy is a 7z with Zstandard (coder 04f71101), which
    // Ether neither streams nor extracts.
    const archive = zipBuild([{ name: "game.lnx", data: ROM }]);
    const { blobs } = store({ [ZIP_URL]: { bytes: archive } });
    (blobs as unknown as { extract: () => Promise<never> }).extract = async () => {
      throw new Error("archive: unsupported 7z coder id:04f71101");
    };
    const verdict = await verifyInArchive(blobs, { sha1: sha1(ROM), crc32: crc32(ROM), size: ROM.length }, ZIP_URL, { name: "game.7z" });
    assert.equal(verdict.ok, false);
    if (verdict.ok) return;
    assert.equal(verdict.absent, true, "noted absent, so a play skips it rather than preparing it again");
    assert.match(verdict.reason, /compression Ether cannot decode/);
  });

  it("is still only unchecked when a member failed for another reason", async () => {
    const archive = zipBuild([{ name: "game.lnx", data: ROM }]);
    const { blobs } = store({ [ZIP_URL]: { bytes: archive } });
    (blobs as unknown as { extract: () => Promise<never> }).extract = async () => {
      throw new Error("blobcache: storage quota exceeded");
    };
    const verdict = await verifyInArchive(blobs, { sha1: sha1(ROM), crc32: crc32(ROM), size: ROM.length }, ZIP_URL, { name: "game.zip" });
    assert.equal(verdict.ok, false);
    if (verdict.ok) return;
    assert.notEqual(verdict.reason.includes("cannot decode"), true);
  });
});
