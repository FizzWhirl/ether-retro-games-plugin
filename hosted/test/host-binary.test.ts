// Blob reads through `__ether_host_binary`, so they do not leak in the guest (`withBinaryReads`).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { withBinaryReads, type BinaryCrossing, type Host } from "../src/host.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { toBytes } from "../src/sources/bytes.ts";

describe("blob reads through the binary crossing", () => {
  it("reads cache and archive ranges through the crossing, not the plain call", async () => {
    const host = new MemoryHost();
    const calls: string[] = [];
    const binary: BinaryCrossing = (name, args) => {
      calls.push(`${name} ${args}`);
      return new Uint8Array([1, 2, 3]).buffer;
    };
    const plainReads: string[] = [];
    const base = { ...host, cache: { ...host.cache!, read: (ref: string) => (plainReads.push(ref), new Uint8Array([9])) } } as Host;
    const wrapped = withBinaryReads(base, binary);
    assert.deepEqual([...toBytes(await wrapped.cache!.read!("blob:a", { offset: 4, length: 3 }))], [1, 2, 3]);
    assert.deepEqual([...toBytes(await wrapped.archive!.open("blob:z", 2, { offset: 0, length: 3 }))], [1, 2, 3]);
    assert.deepEqual(calls, [
      'cache.read ["blob:a",{"offset":4,"length":3}]',
      'archive.open ["blob:z",2,{"offset":0,"length":3}]',
    ]);
    assert.deepEqual(plainReads, []);
  });

  it("refuses an answer that is not an ArrayBuffer rather than reading it some other way", async () => {
    const host = new MemoryHost();
    const odd = withBinaryReads(host, () => ({ bodyBase64: "AQ==" }));
    await assert.rejects(async () => await odd.cache.read("blob:a", { offset: 0, length: 1 }), /answered no ArrayBuffer/);
  });

  it("reads a batch through the crossing's packed answer", async () => {
    const host = new MemoryHost();
    const buffer = new Uint8Array([1, 2, 3, 4, 5]).buffer;
    const wrapped = withBinaryReads(host, (name) => {
      assert.equal(name, "archive.read");
      return { metaJson: JSON.stringify([{ index: 0, member: 4, size: 2, offset: 0 }, { index: 1, member: 7, size: 3, offset: 2 }]), buffer };
    });
    const results = await wrapped.archive.read("blob:z", [{ member: 4, offset: 0, length: 2 }, { member: 7, offset: 0, length: 3 }]);
    assert.deepEqual(results.map((result) => [result.member, [...result.bytes!]]), [[4, [1, 2]], [7, [3, 4, 5]]]);
  });

  it("gives a fault from the crossing the code the plain call's prelude would", async () => {
    const host = new MemoryHost();
    const wrapped = withBinaryReads(host, () => {
      throw new Error('host call failed: __ETHER_FAULT__{"code":"not_found","message":"no such blob"}');
    });
    await assert.rejects(wrapped.cache!.read!("blob:gone", { offset: 0, length: 1 }) as Promise<unknown>, (caught: Error & { code?: string }) => {
      assert.equal(caught.code, "not_found");
      return true;
    });
  });
});
