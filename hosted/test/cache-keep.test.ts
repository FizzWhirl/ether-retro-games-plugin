// Keeping the verified ROMs when large temporaries go into the same cache.
//
// Ether's library cache evicts least-recently-opened first (`blobcache.Namespace.Sweep`) and a
// plugin cannot delete. `MemoryHost` with `cacheQuotaBytes` sweeps the same way, so these tests
// show the order the host would evict in: the ROMs first without the guard, the oldest temporary
// first with it.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { BlobStore, setCacheWriteGuard } from "../src/sources/blob.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { checkVerified, rememberVerified, verifiedKey } from "../src/intake/resolve.ts";
import { KEEP_STATE_KEY, keepVerifiedGuardWith, keepVerifiedWarm } from "../src/intake/keep.ts";

const TEMP = (n: number) => `https://example.test/temporary-${n}.zip`;

function bytes(seed: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = (seed * 31 + i * 7) & 0xff;
  return out;
}

/** A host with a 1,000-byte cache, three 50-byte verified ROMs and three 400-byte downloads. */
async function setUp(options: { unitBudget?: number } = {}) {
  const network: Record<string, { bytes: Uint8Array }> = {};
  for (const n of [1, 2, 3]) network[TEMP(n)] = { bytes: bytes(100 + n, 400) };
  const host = new MemoryHost({
    network,
    cacheQuotaBytes: 1_000,
    ...(options.unitBudget !== undefined ? { readBytes: 1 << 20, unitBudget: options.unitBudget } : {}),
  });
  const roms: Array<{ sha1: string; blob: string }> = [];
  for (const n of [1, 2, 3]) {
    const sha1 = String(n).repeat(40);
    const blob = host.putBlob(bytes(n, 50));
    await rememberVerified(host.kv, sha1, { blob, size: 50, at: `2026-11-0${n}T00:00:00.000Z` });
    roms.push({ sha1, blob });
  }
  return { host, roms, store: new BlobStore(host, LIBRARY_KEY) };
}

afterEach(() => {
  setCacheWriteGuard(null);
});

describe("the cache write guard", () => {
  it("without it, three downloads evict the verified ROMs before the downloads (the live failure)", async () => {
    const { host, roms, store } = await setUp();
    for (const n of [1, 2, 3]) await store.fetch(TEMP(n), `temporary-${n}.zip`);
    for (const rom of roms) assert.equal(host.blob(rom.blob), undefined, "evicted, as 39 of 41 were live");
  });

  it("with it, the oldest download is evicted and every verified ROM stays", async () => {
    setCacheWriteGuard(keepVerifiedGuardWith({ everyBytes: 100 }));
    const { host, roms, store } = await setUp();
    const fetched = [];
    for (const n of [1, 2, 3]) fetched.push(await store.fetch(TEMP(n), `temporary-${n}.zip`));
    for (const rom of roms) {
      assert.notEqual(host.blob(rom.blob), undefined);
      assert.notEqual((await checkVerified(host, rom.sha1)).blob, null);
    }
    assert.equal(host.blob(fetched[0]!.blob), undefined, "the first temporary went instead");
    assert.notEqual(host.blob(fetched[2]!.blob), undefined);
  });

  it("refreshes only after enough has been written since the last refresh", async () => {
    setCacheWriteGuard(keepVerifiedGuardWith({ everyBytes: 1_000 }));
    const { host, store } = await setUp();
    await store.fetch(TEMP(1), "temporary-1.zip");
    assert.equal(JSON.parse(host.kv.get(KEEP_STATE_KEY) as string).bytesSince, 400);
    await store.fetch(TEMP(2), "temporary-2.zip");
    // 400 < 1,000, so the second write did not refresh: the count carried on.
    assert.equal(JSON.parse(host.kv.get(KEEP_STATE_KEY) as string).bytesSince, 800);
  });

  it("never refreshes on a viewer-sized budget, but keeps counting", async () => {
    setCacheWriteGuard(keepVerifiedGuardWith({ everyBytes: 100 }));
    const { host, roms, store } = await setUp({ unitBudget: 50_000 });
    for (const n of [1, 2, 3]) await store.fetch(TEMP(n), `temporary-${n}.zip`);
    for (const rom of roms) assert.equal(host.blob(rom.blob), undefined);
    assert.equal(JSON.parse(host.kv.get(KEEP_STATE_KEY) as string).bytesSince, 1_200);
  });

  it("a failing guard does not fail the write", async () => {
    setCacheWriteGuard({
      before: async () => {
        throw new Error("kv is full");
      },
      after: async () => {
        throw new Error("kv is full");
      },
    });
    const { store } = await setUp();
    const result = await store.fetch(TEMP(1), "temporary-1.zip");
    assert.equal(result.size, 400);
  });
});

describe("keepVerifiedWarm", () => {
  it("forgets a record whose blob is already gone, so the file is verified again", async () => {
    const { host, roms } = await setUp();
    host.evict((ref) => ref !== roms[0]!.blob);
    const report = await keepVerifiedWarm(host);
    assert.deepEqual(report, { touched: 2, forgotten: 1, skipped: 0 });
    assert.equal(host.kv.get(verifiedKey(roms[0]!.sha1)), null);
  });

  it("keeps the most recently verified within the byte budget, and skips the rest", async () => {
    const { host } = await setUp();
    const report = await keepVerifiedWarm(host, { budgetBytes: 100 });
    assert.deepEqual(report, { touched: 2, forgotten: 0, skipped: 1 });
  });

  it("leaves a verification outside the budget to age out first", async () => {
    const { host, roms, store } = await setUp();
    await store.fetch(TEMP(1), "temporary-1.zip");
    await store.fetch(TEMP(2), "temporary-2.zip");
    // 950 of 1,000 bytes held. Only the two newest verifications fit a 100-byte budget, so the
    // oldest ROM is now older than both downloads and the next sweep reaches it first.
    await keepVerifiedWarm(host, { budgetBytes: 100 });
    await store.fetch(TEMP(3), "temporary-3.zip");
    assert.equal(host.blob(roms[0]!.blob), undefined, "the oldest verification, outside the budget, went first");
    assert.notEqual(host.blob(roms[1]!.blob), undefined);
    assert.notEqual(host.blob(roms[2]!.blob), undefined);
  });
});
