// Deleting large temporaries (`cache.delete`, ether#631) and reading flagged archive members by
// index (ether#632). ADR-0030.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { sha1, sha256, zipBuild } from "../src/testing/digest.ts";
import {
  BlobStore,
  RECENT_ARCHIVES_KEY,
  RECENT_ARCHIVE_MS,
  ARCHIVE_IN_USE_MS,
  CACHE_TIGHT_MS,
  guardedCacheWrite,
  setCacheWriteGuard,
  setRecentTemporaryBytes,
} from "../src/sources/blob.ts";
import { discardTemporaries, resetDiscards, setKeptRefs } from "../src/sources/discard.ts";
import { verifyInArchive } from "../src/sources/verify.ts";
import { KEEP_STATE_KEY, keepVerifiedGuardWith, keptRefs } from "../src/intake/keep.ts";
import { checkVerified, rememberVerified } from "../src/intake/resolve.ts";
import { BIOS_FILE_KEY } from "../src/sources/bios-file.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";

const SET = (n: number) => `https://example.test/set-${n}.zip`;

function bytes(seed: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = (seed * 31 + i * 7) & 0xff;
  return out;
}

/** A set archive: two discs of the same size, so checking disc 2 first extracts disc 1 and rejects it. */
function discSet(seed: number) {
  const disc1 = bytes(seed, 300);
  const disc2 = bytes(seed + 1, 300);
  return {
    disc1,
    disc2,
    zip: zipBuild([
      { name: "Game (Disc 1).bin", data: disc1, method: "store" },
      { name: "Game (Disc 2).bin", data: disc2, method: "store" },
    ]),
  };
}

function expected(data: Uint8Array) {
  return { sha1: sha1(data), crc32: "", size: data.length };
}

function newHost(network: Record<string, { bytes: Uint8Array }>, extra: { unitBudget?: number } = {}) {
  return new MemoryHost({
    network,
    ...(extra.unitBudget !== undefined ? { readBytes: 1 << 20, unitBudget: extra.unitBudget } : {}),
  });
}

beforeEach(() => {
  resetDiscards();
  setKeptRefs(keptRefs);
});

afterEach(() => {
  setKeptRefs(null);
  setCacheWriteGuard(null);
  setRecentTemporaryBytes(null);
});

describe("what cache.delete is not used for", () => {
  it("deletes nothing without a kept-refs provider, the one unsafe default refused", async () => {
    setKeptRefs(null);
    const host = newHost({});
    const ref = host.putBlob(bytes(9, 10));
    assert.deepEqual(await discardTemporaries(host, [ref], "test"), []);
    assert.deepEqual(host.deleted, []);
  });

  it("deletes nothing on a viewer-sized budget: reading the kept set does not fit in one", async () => {
    const host = newHost({}, { unitBudget: 50_000 });
    const ref = host.putBlob(bytes(9, 10));
    assert.deepEqual(await discardTemporaries(host, [ref], "test"), []);
    assert.equal(host.blob(ref)?.length, 10);
  });
});

describe("verifying a member inside an archive", () => {
  it("deletes a member that did not match, and keeps the one that did", async () => {
    const set = discSet(2);
    const host = newHost({ [SET(2)]: { bytes: set.zip } });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const verdict = await verifyInArchive(blobs, expected(set.disc2), SET(2), { name: "set-2.zip" });
    assert.equal(verdict.ok, true);
    assert.equal(host.blob(`blob:${sha256(set.disc1)}`), undefined, "disc 1 was extracted, did not match, and is gone");
    assert.equal(host.blob(`blob:${sha256(set.disc2)}`)?.length, 300, "the verified member stays");
  });

  it("never deletes a rejected member whose bytes another game's verified record names", async () => {
    // A ref is its bytes. Disc 1 verified earlier is the same blob as disc 1 extracted now while
    // looking for disc 2; deleting the "temporary" would delete the file Ether serves.
    const set = discSet(3);
    const host = newHost({ [SET(3)]: { bytes: set.zip } });
    const disc1 = host.putBlob(set.disc1);
    await rememberVerified(host.kv, sha1(set.disc1), { blob: disc1, size: 300, at: "2026-11-01T00:00:00.000Z" });
    resetDiscards(); // a fresh instance: only the KV record can say it is kept
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const verdict = await verifyInArchive(blobs, expected(set.disc2), SET(3), { name: "set-3.zip" });
    assert.equal(verdict.ok, true);
    assert.equal(host.blob(disc1)?.length, 300);
    assert.equal(host.deleted.includes(disc1), false);
  });

  it("keeps the newest archive, so the second disc of the same set reuses it without a download", async () => {
    const set = discSet(4);
    const host = newHost({ [SET(4)]: { bytes: set.zip } });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    await verifyInArchive(blobs, expected(set.disc1), SET(4), { name: "set-4.zip" });
    const second = await verifyInArchive(blobs, expected(set.disc2), SET(4), { name: "set-4.zip" });
    assert.equal(second.ok, true);
    assert.equal(host.cached.filter((request) => request.url === SET(4)).length, 1, "downloaded once");
    assert.equal(host.blob(`blob:${sha256(set.zip)}`)?.length, set.zip.length, "still there for a third file");
  });

  it("deletes older temporary copies no job uses any more once the newer ones pass the byte budget, never a durable one", async () => {
    setRecentTemporaryBytes(1); // only the newest temporary copy is kept
    const sets = [5, 6, 7].map(discSet);
    const host = newHost(Object.fromEntries(sets.map((set, at) => [SET(5 + at), { bytes: set.zip }])));
    const blobs = new BlobStore(host, LIBRARY_KEY);
    // The first is kept durable: Ether serves it as a container volume.
    // Each is fetched once the one before is no longer in use: a copy in use is kept (the next test).
    let clock = Date.now();
    await blobs.archiveForChecking(SET(5), "set-5.zip", () => clock, { durable: true });
    clock += ARCHIVE_IN_USE_MS;
    await blobs.archiveForChecking(SET(6), "set-6.zip", () => clock);
    clock += ARCHIVE_IN_USE_MS;
    await blobs.archiveForChecking(SET(7), "set-7.zip", () => clock);
    const ref = (n: number) => `blob:${sha256(sets[n - 5]!.zip)}`;
    assert.equal(host.blob(ref(5))?.length, sets[0]!.zip.length, "durable: never deleted");
    assert.equal(host.blob(ref(6)), undefined, "an older temporary copy past the budget");
    assert.equal(host.blob(ref(7))?.length, sets[2]!.zip.length, "the newest temporary copy");
    const listed = JSON.parse(host.kv.get(RECENT_ARCHIVES_KEY) as string) as Array<{ url: string }>;
    assert.deepEqual(listed.map((entry) => entry.url), [SET(7), SET(5)], "the list never names a deleted copy");
  });

  // Two sets over the byte budget prepared together deleted each other's archive after every file, so
  // each downloaded its own again for each of its discs.
  it("keeps the copies of two sets being taken apart at once, whatever their size, until neither is used", async () => {
    setRecentTemporaryBytes(1);
    const sets = [5, 6].map(discSet);
    const host = newHost(Object.fromEntries(sets.map((set, at) => [SET(5 + at), { bytes: set.zip }])));
    const blobs = new BlobStore(host, LIBRARY_KEY);
    let clock = Date.now();
    for (let file = 0; file < 4; file += 1) {
      for (const n of [5, 6]) {
        await blobs.archiveForChecking(SET(n), `set-${n}.zip`, () => clock);
        clock += ARCHIVE_IN_USE_MS / 4;
      }
    }
    assert.equal(host.cached.length, 2, "each set's archive is downloaded once");
    clock += ARCHIVE_IN_USE_MS;
    await blobs.pruneRecentArchives(() => clock);
    assert.equal(host.blob(`blob:${sha256(sets[0]!.zip)}`), undefined, "over the budget and unused: maintenance deletes it");
    assert.equal(host.blob(`blob:${sha256(sets[1]!.zip)}`)?.length, sets[1]!.zip.length, "the newest is kept");
  });

  // In a cache of about three sets, two sets' archives stayed while their verified discs were evicted, for ever.
  it("keeps only the newest copy once a file verified just now was found evicted, for as long as that says the cache is tight", async () => {
    setRecentTemporaryBytes(1);
    const sets = [5, 6].map(discSet);
    const host = newHost(Object.fromEntries(sets.map((set, at) => [SET(5 + at), { bytes: set.zip }])));
    const blobs = new BlobStore(host, LIBRARY_KEY);
    const now = Date.now();
    const held = () => sets.map((set) => host.blob(`blob:${sha256(set.zip)}`) !== undefined);
    const gone = async (sha1: string, at: number) => {
      await rememberVerified(host.kv, sha1, { blob: `blob:${sha1.slice(0, 1).repeat(64)}`, size: 1, at: new Date(at).toISOString() });
      assert.equal((await checkVerified(host, sha1)).evicted, true);
    };
    await gone("a".repeat(40), now - 2 * CACHE_TIGHT_MS);
    for (const n of [5, 6]) await blobs.archiveForChecking(SET(n), `set-${n}.zip`);
    assert.deepEqual(held(), [true, true], "a file verified long ago is evicted in any cache");
    await gone("c".repeat(40), now - 60_000);
    await blobs.pruneRecentArchives();
    assert.deepEqual(held(), [false, true]);
    await blobs.archiveForChecking(SET(5), "set-5.zip", () => now + CACHE_TIGHT_MS + 60_000);
    assert.deepEqual(held(), [true, false], "past its hour");
  });

  it("does not delete a temporary copy whose bytes are also a durable copy", async () => {
    // A mirror serving the same bytes: the temporary copy and the durable one are one blob.
    const set = discSet(8);
    const other = discSet(10);
    const host = newHost({ [SET(8)]: { bytes: set.zip }, [`${SET(8)}?mirror`]: { bytes: set.zip }, [SET(10)]: { bytes: other.zip } });
    setRecentTemporaryBytes(1);
    const blobs = new BlobStore(host, LIBRARY_KEY);
    let clock = Date.now();
    await blobs.archiveForChecking(SET(8), "set-8.zip", () => clock, { durable: true });
    await blobs.archiveForChecking(`${SET(8)}?mirror`, "mirror.zip", () => clock);
    resetDiscards(); // a fresh instance: only the records can say it is kept
    clock += ARCHIVE_IN_USE_MS; // the mirror's copy is no longer in use
    await blobs.archiveForChecking(SET(10), "set-10.zip", () => clock); // pushes the mirror's copy out of the list
    assert.equal(host.blob(`blob:${sha256(set.zip)}`)?.length, set.zip.length, "the durable copy is the same blob");
    assert.equal(host.deleted.includes(`blob:${sha256(set.zip)}`), false);
  });

  it("prunes copies past their hour, as maintenance does", async () => {
    const set = discSet(11);
    const host = newHost({ [SET(11)]: { bytes: set.zip } });
    const blobs = new BlobStore(host, LIBRARY_KEY);
    let clock = 1_000_000;
    await blobs.archiveForChecking(SET(11), "set-11.zip", () => clock);
    clock += RECENT_ARCHIVE_MS;
    await blobs.pruneRecentArchives(() => clock);
    assert.equal(host.blob(`blob:${sha256(set.zip)}`), undefined);
    assert.deepEqual(JSON.parse(host.kv.get(RECENT_ARCHIVES_KEY) as string), []);
  });
});

describe("what the kept set protects", () => {
  it("names served files, fetched BIOS files, durable archives, catalogue pointers and in-progress passes", async () => {
    const host = newHost({});
    const ref = (n: number) => `blob:${String(n).repeat(64).slice(0, 64)}`;
    await rememberVerified(host.kv, "a".repeat(40), { blob: ref(1), size: 1, at: "" });
    host.kv.put(`${BIOS_FILE_KEY}${"b".repeat(40)}`, ref(2));
    host.kv.put(RECENT_ARCHIVES_KEY, JSON.stringify([
      { url: "u", blob: ref(3), size: 1, at: 0, durable: true },
      { url: "v", blob: ref(4), size: 1, at: 0 },
    ]));
    // The Minerva index's key, at its current version (v3 since ADR-0071).
    host.kv.put("minerva:v5:x", JSON.stringify({ listing: ref(5) }));
    host.kv.put("ingest:v1:progress:dump:gb", JSON.stringify({ blob: ref(6), chunks: [ref(7)] }));
    const kept = await keptRefs(host);
    for (const n of [1, 2, 3, 5, 6, 7]) assert.equal(kept.has(ref(n)), true, `ref ${n}`);
    assert.equal(kept.has(ref(4)), false, "a temporary copy is not kept by the list");
  });

  it("a record the caller has just deleted stops keeping what it named, even in a cached copy", async () => {
    const host = newHost({});
    const dump = host.putBlob(bytes(12, 40));
    host.kv.put("ingest:v1:progress:dump:gb", JSON.stringify({ blob: dump }));
    assert.deepEqual(await discardTemporaries(host, [dump], "test"), [], "kept while the cursor names it");
    host.kv.delete("ingest:v1:progress:dump:gb");
    assert.deepEqual(await discardTemporaries(host, [dump], "test", ["ingest:v1:progress:dump:gb"]), [dump]);
  });
});

describe("the write guard", () => {
  it("does not count a temporary towards the next refresh, and still counts what stays", async () => {
    setCacheWriteGuard(keepVerifiedGuardWith({ everyBytes: 100 }));
    const host = newHost({});
    const state = () => JSON.parse((host.kv.get(KEEP_STATE_KEY) as string | null) ?? '{"bytesSince":0}').bytesSince as number;
    await guardedCacheWrite(host, async () => ({ size: 1_000 }), { temporary: true });
    assert.equal(state(), 0);
    await guardedCacheWrite(host, async () => ({ size: 50 }));
    assert.equal(state(), 50);
  });
});

describe("a dump read by an import", () => {
  function dump(count: number): Uint8Array {
    const members = [];
    for (let at = 0; at < count; at += 1) {
      const game = {
        Name: `Game ${at}`,
        Attributes: [{
          attributeName: "ROMs",
          Value: [{ Name: `g${at}.bin`, Size: 1024, Crc: "11111111", Sha1: at.toString(16).padStart(40, "0"), SignatureSource: "NoIntros", Country: { US: "United States" } }],
        }],
      };
      members.push({ name: `Game ${at} (${at}).json`, data: utf8Encode(JSON.stringify(game)) });
    }
    return zipBuild(members);
  }

  it("keeps the dump while a slice may come back to it, and deletes it once the platform is written", async () => {
    const target = PINNED_PLATFORMS.find((platform) => platform.slug === "arduboy")!;
    const zip = dump(3);
    const host = new MemoryHost({ network: { [target.url!]: { bytes: zip } } });
    const store = new IndexStore(host.kv, host);
    const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv, membersPerSlice: 1 });
    const dumpRef = `blob:${sha256(zip)}`;
    let step = await ingest.platform("arduboy");
    assert.equal(step.state, "partial");
    assert.equal(host.blob(dumpRef)?.length, zip.length, "the cursor names it: the next slice reads on from it");
    for (let guard = 0; guard < 6 && step.state === "partial"; guard += 1) step = await ingest.platform("arduboy");
    assert.equal(step.state, "ingested");
    assert.equal(step.games, 3);
    assert.equal(host.blob(dumpRef), undefined, "read, converted and written: deleted");
    assert.equal(host.cached.filter((request) => request.url === target.url).length, 1, "downloaded once for all slices");
    for (const meta of await store.platforms()) {
      for (const ref of JSON.stringify(meta).match(/blob:[0-9a-f]{64}/g) ?? []) assert.ok(host.blob(ref), `index blob ${ref}`);
    }
  });
});

describe("flagged members, read by index", () => {
  const members = [
    { name: "ok (1).json", data: utf8Encode('{"n":1}') },
    { name: "set\\flagged (2).json", data: utf8Encode('{"n":2}') },
    { name: "set\\flagged (3).json", data: utf8Encode('{"n":3}'), method: "store" as const },
  ];

  async function open() {
    const zip = zipBuild(members);
    const host = new MemoryHost({ network: { [SET(14)]: { bytes: zip } } });
    const archive = await new BlobStore(host, LIBRARY_KEY).archive(SET(14), "dump.zip");
    host.archiveCalls.length = 0;
    return { host, archive, zip };
  }

  it("still flags them in the listing, as Ether's archive.list does", async () => {
    const { archive } = await open();
    assert.deepEqual(archive.members.filter((member) => member.unsafe).map((member) => member.index), [1, 2]);
  });

  it("reads them in one batch, writing nothing else", async () => {
    const { host, archive, zip } = await open();
    const read = await archive.bytesMany(archive.members);
    for (const member of archive.members) assert.deepEqual(read.get(member.index), members[member.index]!.data);
    assert.deepEqual(host.archiveCalls, ["read"], "one batch holding all three");
    assert.deepEqual(host.refsIn(LIBRARY_KEY), [`blob:${sha256(zip)}`]);
  });

  it("reads one through bytes() directly", async () => {
    const { host, archive } = await open();
    assert.deepEqual(await archive.bytes(archive.members[2]!), members[2]!.data);
    assert.deepEqual(host.archiveCalls, ["open"]);
  });

});
