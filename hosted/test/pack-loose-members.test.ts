// A loose file inside a pack ZIP as a game's copy, by its CRC-32 and size (ADR-0100).
//
// What this file pins:
//
//   * a pack's loose members (not archives) are indexed by the CRC-32 and size the pack ZIP's own
//     directory gives them, so a catalogue file with that CRC-32 and size is held whatever its name;
//   * a named pack set is opened on any platform, not only a pack platform;
//   * archive.org's listing has no CRC-32, so a pack whose listing names loose files is listed from its
//     ZIP's directory, read by range;
//   * a play reads the member out of the pack ZIP by range and verifies it, without downloading the pack.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ArchiveOrgProvider } from "../src/providers/archiveorg.ts";
import { CollectionIndexer, packedKey, clearParsedBuckets, type SetSource } from "../src/providers/collections.ts";
import { advanceSetIndex } from "../src/providers/set-index-build.ts";
import { PACK_SETS, type PackMember } from "../src/providers/packs.ts";
import { resolveItem } from "../src/intake/resolve.ts";
import { heldInIndex } from "../src/testing/held.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { crc32 } from "../src/sources/crc32.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import type { StoredGame } from "../src/sources/store.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const SET = "nongoodvpac-finale";
const ZIP = "NonGoodVPac.zip";
const ZIP_URL = `https://archive.org/download/${SET}/${ZIP}`;
const ROM = utf8Encode("Backgammon, a Videopac cart in miniature");
const STORED = "Backgammon (1980)(Philips)(EU)/Backgammon (1980)(Philips)(EU).bin";
const PART = { rom: "vp_48.bin", sha1: sha1Hex(ROM), crc32: crc32(ROM), size: ROM.length };

/** A fake archive.org with one pack of loose carts, listed with each member's CRC-32. */
function source(members: PackMember[]): SetSource & { listed: string[] } {
  const listed: string[] = [];
  return {
    listed,
    async sets() {
      throw new Error("the resumable build uses setIds");
    },
    async setIds() {
      return [{ identifier: SET, publicDate: "2020-01-01", filesCount: 1 }];
    },
    async files() {
      return [{ name: ZIP, size: 2_022_452 }];
    },
    async members(identifier: string, archive: string) {
      listed.push(`${identifier}/${archive}`);
      return members;
    },
  };
}

const MEMBERS: PackMember[] = [
  { name: STORED, size: ROM.length, crc32: PART.crc32 },
  { name: "Other/Other.bin", size: 4_096, crc32: "0badf00d" },
  { name: "NoCrc/NoCrc.bin", size: 2_048 },
  { name: "Readme.txt", size: 300, crc32: "12345678" },
];

async function build(slug: string, provider: SetSource, host = new MemoryHost()) {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  for (let call = 0; call < 5; call += 1) {
    const step = await advanceSetIndex(host, slug, { provider, blobs, label: "Videopac", deadlineAt: Number.POSITIVE_INFINITY });
    if (step.state === "complete") return { host, blobs, indexer: new CollectionIndexer(host.kv, { blobs }) };
  }
  throw new Error("the build did not finish");
}

function game(part: { rom: string; sha1: string; crc32: string; size: number }): StoredGame {
  return { title: "Backgammon (Europe)", parts: [part] } as unknown as StoredGame;
}

describe("a pack's loose members", () => {
  it("are held by CRC-32 and size, whatever the catalogue names them", async () => {
    assert.ok(PACK_SETS.has(SET), "the named pack set");
    const provider = source(MEMBERS);
    const { host, indexer, blobs } = await build("videopac", provider);
    assert.deepEqual(provider.listed, [`${SET}/${ZIP}`], "opened on a platform that is not a pack platform");

    const found = await indexer.lookupPacked("videopac", PART.crc32, PART.size, blobs);
    assert.equal(found?.identifier, SET);
    assert.equal(found?.name, `${ZIP}/${STORED}`);
    assert.equal(await indexer.lookupPacked("videopac", PART.crc32, PART.size + 1, blobs), null, "the size is part of the identity");

    const files = new Set([packedKey(PART.crc32.toUpperCase(), PART.size), packedKey("0badf00d", 4_096), packedKey("12345678", 300)]);
    const exact = await indexer.exactMatches("videopac", blobs, { sha1: new Set(), packed: files }, 0, () => false);
    assert.deepEqual(exact?.packed.sort(), [packedKey("0badf00d", 4_096), packedKey(PART.crc32, PART.size)].sort(), "a text file is no game");
    assert.equal(await heldInIndex(host, "videopac", game(PART)), true, "sourced for 1G1R");
    assert.equal(await heldInIndex(host, "videopac", game({ ...PART, crc32: "ffffffff" })), false);
  });

  it("are held without their names, which only a play reads, from a blob of its own", async () => {
    const members: PackMember[] = [...MEMBERS, { name: "Two Disks (1984)(Philips)/Two Disks (1984)(Philips)(Disk 1 of 2).bin", size: 512, crc32: "0000beef" }];
    const host = new MemoryHost();
    const { indexer, blobs } = await build("videopac", source(members), host);
    const record = JSON.parse(String(host.kv.get("collections:lookup:v1:videopac"))) as { packed: string[]; packedNames: string[] };
    const buckets = record.packed.filter((ref) => ref !== "");
    assert.ok(buckets.length > 0);
    for (const ref of buckets) assert.doesNotMatch(new TextDecoder().decode(await blobs.read(ref)), /Backgammon|Philips/, "a bucket holds no member's name");

    // Each name comes back whole, the per-game folder TOSEC repeats included.
    assert.equal((await indexer.lookupPacked("videopac", PART.crc32, PART.size, blobs))?.name, `${ZIP}/${STORED}`);
    assert.equal((await indexer.lookupPacked("videopac", "0badf00d", 4_096, blobs))?.name, `${ZIP}/Other/Other.bin`);
    assert.equal((await indexer.lookupPacked("videopac", "0000beef", 512, blobs))?.name, `${ZIP}/${members[4]!.name}`);

    // Without the names, 1G1R is still answered; a play finds nothing it could not name.
    host.evict((ref) => !record.packedNames.includes(ref));
    clearParsedBuckets();
    assert.equal(await heldInIndex(host, "videopac", game(PART)), true);
    assert.equal(await new CollectionIndexer(host.kv, { blobs }).lookupPacked("videopac", PART.crc32, PART.size, blobs), null);
  });

  it("are listed from the pack ZIP's directory, which has their CRC-32s, when archive.org's listing names loose files", async () => {
    const pack = zipBuild([
      { name: STORED, data: ROM },
      { name: "Readme.txt", data: utf8Encode("read me") },
    ]);
    const listing = `<table><tr><td><a href="x">${STORED}</a><td><td id="size">${ROM.length}</td></tr></table>`;
    const host = new MemoryHost({
      network: { [ZIP_URL]: { bytes: pack } },
      respond: (request) => (request.url === `${ZIP_URL}/` ? { status: 200, body: listing } : undefined),
    });
    const members = await new ArchiveOrgProvider(host).members(SET, ZIP);
    assert.deepEqual(
      members.find((member) => member.name === STORED),
      { name: STORED, size: ROM.length, crc32: PART.crc32 },
    );
    assert.ok(host.requests.some((request) => request.url === ZIP_URL && request.headers?.Range !== undefined), "read by range");
  });

  it("are read out of the pack ZIP by range when played, verified, and the pack is not downloaded", async () => {
    const pack = zipBuild([
      { name: "Other/Other.bin", data: utf8Encode("another cart") },
      { name: STORED, data: ROM },
    ]);
    const host = new MemoryHost({ network: { [ZIP_URL]: { bytes: pack } } });
    await build("videopac", source(MEMBERS), host);

    const nothing = { candidates: async () => [], verified: async () => null, wrappers: async () => [] } as unknown as ArchiveOrgProvider;
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), nothing, {
      title: "Backgammon (Europe)",
      parts: [PART],
      platformSlug: "videopac",
    });
    assert.ok(answer.sources.length > 0, answer.reasons.join(" | "));
    assert.match(answer.sources[0]?.id ?? "", /^verified:/);
    const reads = host.requests.filter((request) => request.url === ZIP_URL);
    assert.ok(reads.length > 0, "the pack ZIP was read");
    assert.ok(reads.every((request) => request.headers?.Range !== undefined), "only by range");
  });

  it("falls back to a guest ranged read when fetchToCache({ member }) faults with ZIP directory not found on a commented ZIP", async () => {
    const rawZip = zipBuild([
      { name: "Other/Other.bin", data: utf8Encode("another cart") },
      { name: STORED, data: ROM },
    ]);
    // Append a 22-byte TorrentZip archive comment (`TORRENTZIPPED-75F54591`) like NonGoodVPac.zip.
    const comment = utf8Encode("TORRENTZIPPED-75F54591");
    const pack = new Uint8Array(rawZip.length + comment.length);
    pack.set(rawZip, 0);
    pack.set(comment, rawZip.length);
    new DataView(pack.buffer).setUint16(rawZip.length - 2, comment.length, true);

    const host = new MemoryHost({ network: { [ZIP_URL]: { bytes: pack } } });
    const origFetchToCache = host.http.fetchToCache.bind(host.http);
    let memberAttempts = 0;
    host.http.fetchToCache = async (request) => {
      if (request.member !== undefined) {
        memberAttempts += 1;
        throw new Error("plugins: ZIP directory not found");
      }
      return await origFetchToCache(request);
    };
    await build("videopac", source(MEMBERS), host);

    const nothing = { candidates: async () => [], verified: async () => null, wrappers: async () => [] } as unknown as ArchiveOrgProvider;
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), nothing, {
      title: "Backgammon (Europe)",
      parts: [PART],
      platformSlug: "videopac",
    });
    assert.equal(memberAttempts, 1, "tried host member fetch first");
    assert.ok(answer.sources.length > 0, answer.reasons.join(" | "));
    assert.match(answer.sources[0]?.id ?? "", /^verified:/);
    const reads = host.requests.filter((request) => request.url === ZIP_URL);
    assert.ok(reads.length > 0, "read the pack ZIP by range");
    assert.ok(reads.every((request) => request.headers?.Range !== undefined), "never downloaded the whole pack ZIP");
  });

  it("does not fall back to a guest ranged read when fetchToCache({ member }) returns bytes failing verification", async () => {
    const wrong = utf8Encode("wrong bytes with same length for testing");
    assert.equal(wrong.length, ROM.length);
    const pack = zipBuild([{ name: STORED, data: ROM }]);
    const host = new MemoryHost({ network: { [ZIP_URL]: { bytes: pack } } });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const origFetchToCache = host.http.fetchToCache.bind(host.http);
    let rangesAfterFetch = 0;
    let fetchAttempted = false;
    host.http.fetchToCache = async (request) => {
      if (request.member !== undefined) {
        fetchAttempted = true;
        const blob = await blobs.putTemporary("wrong.bin", wrong);
        return {
          blob,
          size: wrong.length,
          status: 206,
          crc32: crc32(wrong),
          md5: "",
          sha1: sha1Hex(wrong),
          etag: "",
        };
      }
      return await origFetchToCache(request);
    };
    const origFetch = host.http.fetch.bind(host.http);
    host.http.fetch = async (request) => {
      if (fetchAttempted && request.url === ZIP_URL && request.headers?.Range !== undefined) rangesAfterFetch += 1;
      return await origFetch(request);
    };
    await build("videopac", source(MEMBERS), host);

    const nothing = { candidates: async () => [], verified: async () => null, wrappers: async () => [] } as unknown as ArchiveOrgProvider;
    const answer = await resolveItem(host, blobs, nothing, {
      title: "Backgammon (Europe)",
      parts: [PART],
      platformSlug: "videopac",
    });
    assert.equal(fetchAttempted, true, "host member fetch ran");
    assert.equal(answer.sources.length, 0, "wrong bytes are refused");
    assert.equal(rangesAfterFetch, 0, "did not fall back to guest ranged read after digest mismatch");
    assert.ok((await host.kv.get(`packbad:v1:${PART.sha1.toLowerCase()}`)) !== null, "remembered as bad pack member");
  });
});
