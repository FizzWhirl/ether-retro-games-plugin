// One game read out of a big remote ZIP by HTTP range (`sources/ranged-zip.ts`), not downloaded whole.
//
// What this file pins:
//
//   * a pack member archive.org's extractor refuses (503) is read from the pack ZIP by range, found
//     under its stored name although archive.org's listing collapsed its doubled space, and verified;
//   * a game inside a large indexed ZIP is read by range when the ZIP's directory holds it by CRC-32 and
//     size, and the ZIP is not downloaded;
//   * the member itself is then taken alone by the host (ether#1618, `fetchToCache` with `member`), on
//     six connections and whatever its size, under its stored name;
//   * a member the directory does not hold, or one of a small ZIP, is fetched as before.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ArchiveOrgProvider } from "../src/providers/archiveorg.ts";
import { CollectionIndexer } from "../src/providers/collections.ts";
import { resolveItem } from "../src/intake/resolve.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { crc32 } from "../src/sources/crc32.ts";
import { RANGED_MEMBER_MAX_BYTES, rangedZipFiles, rangedZipsFiles } from "../src/sources/ranged-zip.ts";
import { sha1Hex } from "../src/sources/sha1.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const nothing = { candidates: async () => [], verified: async () => null, wrappers: async () => [] } as unknown as ArchiveOrgProvider;

function partOf(rom: string, bytes: Uint8Array) {
  return { rom, sha1: sha1Hex(bytes), crc32: crc32(bytes), size: bytes.length };
}

describe("a pack member archive.org's extractor refuses", () => {
  // Measured 2026-12-17 on the 2012 Commodore PET pack: its 33 members sit under `Commodore Pet  [TOSEC]/`
  // (two spaces), archive.org's listing writes one, and its extractor answers 503 for every member. The
  // pack ZIP itself answers ranged requests (206).
  const PACK = "example-pet-tosec-pack-2000";
  const ZIP = `${PACK}.zip`;
  const ZIP_URL = `https://archive.org/download/${PACK}/${ZIP}`;
  const LISTED = "Commodore Pet [TOSEC]/Commodore PET - Games (TOSEC-v2011-10-06_CM)/Bomber (19xx)(-)(de).zip";
  const STORED = "Commodore Pet  [TOSEC]/Commodore PET - Games (TOSEC-v2011-10-06_CM)/Bomber (19xx)(-)(de).zip";
  const ROM = utf8Encode("Bomber, a PET program in miniature");
  const PART = partOf("Bomber (19xx)(-)(de).prg", ROM);

  async function packHost(): Promise<{ host: MemoryHost; ranged: () => number }> {
    const pack = zipBuild([
      { name: "Commodore Pet  [TOSEC]/Commodore PET - Games (TOSEC-v2011-10-06_CM)/Space War (19xx)(-).zip", data: zipBuild([{ name: "Space War (19xx)(-).prg", data: utf8Encode("another game") }]) },
      { name: STORED, data: zipBuild([{ name: PART.rom, data: ROM }]) },
    ]);
    const host = new MemoryHost({
      network: { [ZIP_URL]: { bytes: pack } },
      respond: (request) => (request.url.startsWith(`${ZIP_URL}/`) ? { status: 503, body: "Service Unavailable" } : undefined),
    });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    await new CollectionIndexer(host.kv, { blobs }).build("cpet", [{ identifier: PACK, files: [{ name: `${ZIP}/${LISTED}`, size: 3_425 }] }]);
    return { host, ranged: () => host.requests.filter((request) => request.url === ZIP_URL && request.headers?.Range !== undefined).length };
  }

  it("is read from the pack ZIP by range and verified", async () => {
    const { host, ranged } = await packHost();
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), nothing, { title: "Bomber (19xx)(-)(de)", parts: [PART], platformSlug: "cpet" });
    assert.ok(answer.sources[0] !== undefined, answer.reasons.join(" | "));
    assert.match(answer.sources[0].id, /^verified:/);
    assert.ok(ranged() > 0, "the pack's directory was read by range");
    assert.deepEqual(host.cached.filter((request) => request.url === ZIP_URL).map((request) => request.member), [STORED], "the member alone, under its stored name");
  });

  it("is refused when the member's checksum is not the catalogue's", async () => {
    const { host } = await packHost();
    const answer = await resolveItem(host, new BlobStore(host, LIBRARY_KEY), nothing, {
      title: "Bomber (19xx)(-)(de)",
      parts: [{ ...PART, sha1: "f".repeat(40) }],
      platformSlug: "cpet",
    });
    assert.equal(answer.sources.length, 0);
  });
});

describe("a game inside a large indexed ZIP", () => {
  // Measured 2026-12-17 on a 3DO disc's Redump ZIP (216.7 MB): its 108-byte `.cue` took
  // the whole archive's download, 76 s, where its directory and own bytes are three ranged requests,
  // 131 KB in 4.5 s. Its 313 MB `.bin` is taken alone too, by the host (ether#1618).
  const SET = "redump-3do";
  const ZIP = "Cowboy Casino (USA).zip";
  const ZIP_URL = `https://archive.org/download/${SET}/${encodeURIComponent(ZIP)}`;
  const CUE = utf8Encode('FILE "Cowboy Casino (USA).bin" BINARY\n  TRACK 01 MODE1/2048\n    INDEX 01 00:00:00\n');
  const BIN = utf8Encode("a 3DO disc image, in miniature");

  async function collectionHost(zip: Uint8Array, size = 216_673_446): Promise<MemoryHost> {
    const host = new MemoryHost({ network: { [ZIP_URL]: { bytes: zip } } });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    await new CollectionIndexer(host.kv, { blobs }).build("3do", [{ identifier: SET, files: [{ name: ZIP, size }] }]);
    return host;
  }

  const resolve = async (host: MemoryHost, part: ReturnType<typeof partOf>) =>
    await resolveItem(
      host,
      new BlobStore(host, LIBRARY_KEY),
      nothing,
      { title: "Cowboy Casino (USA)", parts: [part], platformSlug: "3do" },
      { downloadLimit: 1024 * 1024 * 1024 },
    );
  const ranged = (host: MemoryHost): boolean => host.requests.some((request) => request.url === ZIP_URL && request.headers?.Range !== undefined);
  const downloaded = (host: MemoryHost): boolean => host.cached.some((request) => request.url === ZIP_URL && request.member === undefined);
  const alone = (host: MemoryHost): Array<string | undefined> => host.cached.filter((request) => request.url === ZIP_URL && request.member !== undefined).map((request) => request.member);

  it("is read by range when the directory holds it by CRC-32 and size, and the ZIP is not downloaded", async () => {
    const host = await collectionHost(zipBuild([{ name: "Cowboy Casino (USA).bin", data: BIN }, { name: "Cowboy Casino (USA).cue", data: CUE }]));
    const answer = await resolve(host, partOf("Cowboy Casino (USA).cue", CUE));
    assert.ok(answer.sources[0] !== undefined, answer.reasons.join(" | "));
    assert.match(answer.sources[0].id, /^verified:/);
    assert.ok(ranged(host), "the directory read by range");
    assert.deepEqual(alone(host), ["Cowboy Casino (USA).cue"]);
    assert.ok(!downloaded(host), "the archive was not downloaded");
  });

  it("is read by the guest out of a zstd ZIP when its stored name is not UTF-8", async () => {
    const rawName = Uint8Array.from([...utf8Encode("Caf"), 0xe9, ...utf8Encode(".cue")]);
    const host = await collectionHost(zipBuild([{ name: "", rawName, data: CUE, method: "zstd" }, { name: "other.bin", data: BIN }]));
    const answer = await resolve(host, partOf("Café.cue", CUE));
    assert.ok(answer.sources[0] !== undefined, answer.reasons.join(" | "));
    assert.match(answer.sources[0].id, /^verified:/);
    assert.deepEqual(alone(host), [], "the host cannot name it");
    assert.ok(!downloaded(host), "the archive was not downloaded");
  });

  it("is downloaded whole, as before, when the directory holds no member with its CRC-32 and size", async () => {
    // A catalogue CRC-32 no member has, beside the right SHA-1: only the whole archive can say it holds
    // the file, by SHA-1, under another CRC-32.
    const host = await collectionHost(zipBuild([{ name: "Cowboy Casino (USA).cue", data: CUE }]));
    const answer = await resolve(host, { ...partOf("Cowboy Casino (USA).cue", CUE), crc32: "00000000" });
    assert.ok(answer.sources[0] !== undefined, answer.reasons.join(" | "));
    assert.ok(downloaded(host), "the archive was downloaded to look for it");
  });

  it("is taken alone by the host however large, where the guest could read only a small one", async () => {
    const disc = new Uint8Array(RANGED_MEMBER_MAX_BYTES + 1).fill(7);
    const host = await collectionHost(zipBuild([{ name: "Cowboy Casino (USA).bin", data: disc, method: "store" }, { name: "Cowboy Casino (USA).cue", data: CUE }]));
    const answer = await resolve(host, partOf("Cowboy Casino (USA).bin", disc));
    assert.ok(answer.sources[0] !== undefined, answer.reasons.join(" | "));
    assert.equal(answer.sources[0].size, disc.length);
    assert.deepEqual(alone(host), ["Cowboy Casino (USA).bin"]);
    assert.ok(!downloaded(host), "the archive was not downloaded");
  });

  it("is downloaded whole, as before, from a ZIP under the size worth reading by range", async () => {
    const host = await collectionHost(zipBuild([{ name: "Cowboy Casino (USA).cue", data: CUE }]), 2_000);
    const answer = await resolve(host, partOf("Cowboy Casino (USA).cue", CUE));
    assert.ok(answer.sources[0] !== undefined, answer.reasons.join(" | "));
    assert.ok(!ranged(host), "no ranged read");
  });
});

describe("several ZIPs' directories read together", () => {
  const url = (name: string): string => `https://archive.org/download/example-dats/${name}.zip`;

  it("answers each as reading it alone does, and null for one that failed", async () => {
    // One bigger than the tail read, so its directory is not all in the first answer.
    const many = Array.from({ length: 2_500 }, (_, at) => ({ name: `Game with a long enough name ${String(at)}.zip`, data: utf8Encode(String(at)) }));
    const host = new MemoryHost({
      network: { [url("small")]: { bytes: zipBuild([{ name: "Game.zip", data: utf8Encode("one") }]) }, [url("large")]: { bytes: zipBuild(many) } },
      respond: (request) => (request.url === url("gone") ? { status: 404, body: "" } : undefined),
    });
    const [small, gone, large] = await rangedZipsFiles(host, [url("small"), url("gone"), url("large")]);
    assert.equal(gone, null);
    assert.equal(large?.length, 2_500);
    assert.deepEqual(small, await rangedZipFiles(host, url("small")));
    assert.deepEqual(large, await rangedZipFiles(host, url("large")));
  });

  it("does not read a directory of a hundred megabytes", async () => {
    const zip = zipBuild([{ name: "source.c", data: utf8Encode("one") }]);
    new DataView(zip.buffer, zip.byteOffset).setUint32(zip.length - 10, 100_000_000, true);
    const host = new MemoryHost({ network: { [url("code")]: { bytes: zip } } });
    await assert.rejects(rangedZipFiles(host, url("code")), /too large to read/);
    assert.equal(host.requests.length, 1);
  });
});
