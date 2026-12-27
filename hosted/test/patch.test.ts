// The BPS and UPS patcher (`sources/patch.ts`): what a patch's header and footer say, and the bytes
// applying it makes, against patches the tests write (`testing/patches.ts`).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { applyPatch, patchFooter, patchFormat } from "../src/sources/patch.ts";
import { crc32 } from "../src/sources/crc32.ts";
import { bpsOf, bpsPatch, ipsOf, ppfOf, upsPatch, vcdiffInt, vcdiffOf } from "../src/testing/patches.ts";

/** Bytes that differ from one place to the next, so a copy from the wrong offset shows. */
function bytesOf(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed;
  for (let i = 0; i < length; i += 1) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

describe("patchFooter", () => {
  it("reads a BPS patch's sizes and checksums", () => {
    const source = bytesOf(1000, 1);
    const target = bytesOf(1200, 2);
    const footer = patchFooter(bpsPatch(source, target));
    assert.deepEqual(footer, { format: "bps", sourceSize: 1000, targetSize: 1200, sourceCrc32: crc32(source), targetCrc32: crc32(target) });
  });

  it("reads a UPS patch's sizes and checksums", () => {
    const source = bytesOf(512, 3);
    const target = source.slice();
    target[7] = target[7]! ^ 0x55;
    const footer = patchFooter(upsPatch(source, target));
    assert.deepEqual(footer, { format: "ups", sourceSize: 512, targetSize: 512, sourceCrc32: crc32(source), targetCrc32: crc32(target) });
  });

  it("answers null for anything else: IPS, xdelta, a truncated patch", () => {
    assert.equal(patchFooter(new TextEncoder().encode("PATCH\0\0\0EOF")), null);
    assert.equal(patchFooter(Uint8Array.from([0xd6, 0xc3, 0xc4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), null);
    assert.equal(patchFooter(new TextEncoder().encode("BPS1")), null);
  });
});

describe("applyPatch", () => {
  it("applies a BPS patch of source and target reads", () => {
    const source = bytesOf(4096, 4);
    const target = source.slice();
    target.set(bytesOf(100, 5), 1000);
    const grown = new Uint8Array(5000);
    grown.set(target);
    grown.set(bytesOf(904, 6), 4096);
    assert.deepEqual(applyPatch(source, bpsPatch(source, grown)), grown);
  });

  it("applies BPS source and target copies, an overlapping target copy repeating its run", () => {
    const source = bytesOf(64, 7);
    const actions = [
      { targetRead: Uint8Array.from([1, 2, 3]) },
      // An overlapping copy three bytes back: 1 2 3 1 2 3 1 2 3 …
      { targetCopy: 9, offset: 0 },
      // A run of one byte, filled.
      { targetRead: Uint8Array.from([9]) },
      { targetCopy: 20, offset: 12 },
      // The source from the middle, then backwards from there.
      { sourceCopy: 16, offset: 40 },
      { sourceCopy: 8, offset: 4 },
      // A non-overlapping copy of what was written first.
      { targetCopy: 6, offset: 0 },
    ];
    const target = Uint8Array.from([
      1, 2, 3,
      1, 2, 3, 1, 2, 3, 1, 2, 3,
      9,
      ...new Array<number>(20).fill(9),
      ...source.slice(40, 56),
      ...source.slice(4, 12),
      1, 2, 3, 1, 2, 3,
    ]);
    assert.deepEqual(applyPatch(source, bpsOf(source, target, actions)), target);
  });

  it("applies a UPS patch, growing the file", () => {
    const source = bytesOf(300, 8);
    const target = new Uint8Array(400);
    target.set(source);
    target[0] = target[0]! ^ 1;
    target.set(bytesOf(50, 9), 120);
    target.set(bytesOf(100, 10), 300);
    assert.deepEqual(applyPatch(source, upsPatch(source, target)), target);
  });

  it("refuses a base of another size than the patch was made for", () => {
    const source = bytesOf(100, 11);
    const target = bytesOf(100, 12);
    assert.throws(() => applyPatch(source.slice(0, 99), bpsPatch(source, target)), /made for a 100-byte file, and this one is 99/);
    assert.throws(() => applyPatch(source.slice(0, 99), upsPatch(source, target)), /made for a 100-byte file, and this one is 99/);
  });

  it("refuses a BPS patch whose actions run past the file", () => {
    const source = bytesOf(10, 13);
    const target = bytesOf(10, 14);
    const patch = bpsOf(source, target, [{ sourceRead: 10 }, { targetRead: Uint8Array.from([1]) }]);
    assert.throws(() => applyPatch(source, patch), /past the end/);
  });

  it("patches 32 MiB, mostly read from the source, without a loop over every byte", () => {
    const source = new Uint8Array(32 * 1024 * 1024);
    for (let at = 0; at < source.length; at += 4096) source[at] = at & 0xff;
    const target = source.slice();
    for (let at = 0; at < target.length; at += 1024 * 1024) target[at + 1] = 0xaa;
    const patch = bpsPatch(source, target);
    const started = performance.now();
    const out = applyPatch(source, patch);
    const ms = performance.now() - started;
    assert.equal(crc32(out), crc32(target));
    // Node runs a byte loop over 32 MiB in tens of milliseconds; native copies take a few.
    assert.ok(ms < 200, `${ms.toFixed(0)} ms`);
  });
});

describe("IPS", () => {
  it("is told apart by its magic, and has no footer to read", () => {
    const patch = ipsOf([{ offset: 3, bytes: Uint8Array.from([1, 2]) }]);
    assert.equal(patchFormat(patch), "ips");
    assert.equal(patchFormat(bpsPatch(bytesOf(10, 1), bytesOf(10, 2))), "bps");
    assert.equal(patchFormat(Uint8Array.from([0x42, 0x50, 0x53, 0])), null);
    assert.equal(patchFooter(patch), null);
  });

  it("writes its records and runs in place, the rest of the source kept", () => {
    const source = bytesOf(1000, 20);
    const target = source.slice();
    target.set([9, 8, 7], 10);
    target.fill(0x42, 500, 600);
    const patch = ipsOf([
      { offset: 10, bytes: Uint8Array.from([9, 8, 7]) },
      { offset: 500, fill: 0x42, count: 100 },
    ]);
    assert.deepEqual(applyPatch(source, patch), target);
    // The source is not changed.
    assert.equal(source[10], bytesOf(1000, 20)[10]);
  });

  it("grows the file for a record past its end, and truncates to the size after EOF", () => {
    const source = bytesOf(100, 21);
    const grown = applyPatch(source, ipsOf([{ offset: 150, bytes: Uint8Array.from([1, 2, 3]) }]));
    assert.equal(grown.length, 153);
    assert.deepEqual(grown.subarray(0, 100), source);
    assert.deepEqual([...grown.subarray(100, 150)], new Array(50).fill(0));
    assert.deepEqual(applyPatch(source, ipsOf([{ offset: 0, bytes: Uint8Array.from([5]) }], 64)).length, 64);
  });

  it("refuses a patch that ends inside a record or never says EOF", () => {
    const whole = ipsOf([{ offset: 0, bytes: Uint8Array.from([1, 2, 3, 4]) }]);
    assert.throws(() => applyPatch(bytesOf(10, 1), whole.subarray(0, 10)), /ends inside a record/);
    assert.throws(() => applyPatch(bytesOf(10, 1), whole.subarray(0, whole.length - 3)), /ends inside a record|no EOF/);
  });

  it("patches 32 MiB with a few records quickly", () => {
    const source = new Uint8Array(32 * 1024 * 1024);
    const records = [];
    // IPS's offsets are three bytes: it reaches the first 16 MiB.
    for (let at = 0; at < 16 * 1024 * 1024; at += 1024 * 1024) records.push({ offset: at, fill: 0xaa, count: 512 });
    const started = performance.now();
    const out = applyPatch(source, ipsOf(records));
    assert.ok(performance.now() - started < 200);
    assert.equal(out[1024 * 1024 + 511], 0xaa);
  });
});

describe("VCDIFF (xdelta3)", () => {
  const source = bytesOf(4096, 30);

  it("is told apart by its magic", () => {
    assert.equal(patchFormat(vcdiffOf([])), "xdelta");
    assert.equal(patchFooter(vcdiffOf([])), null);
  });

  it("copies from the source, adds, runs and copies from here, the window checked by its Adler-32", () => {
    const added = Uint8Array.from([1, 2, 3, 4, 5]);
    const target = new Uint8Array([...source.subarray(100, 200), ...added, ...new Array<number>(7).fill(0x33), ...source.subarray(150, 170)]);
    const patch = vcdiffOf([
      {
        segment: { from: "source", position: 0, length: source.length },
        ops: [
          { copy: 100, mode: 0, addr: 100 },
          { add: added },
          { run: 7, byte: 0x33 },
          // HERE: the address counted back from where the copy writes (the source, then what is made).
          { copy: 20, mode: 1, addr: source.length + 112 - 150 },
        ],
        target,
        adler: true,
      },
    ]);
    assert.deepEqual(applyPatch(source, patch), target);
  });

  it("reads the default code table's compound codes, and the near and same address caches", () => {
    // Code 163 is ADD 1 then COPY 4 in mode 0; 247 is COPY 4 in mode 0 then ADD 1; 2 is ADD 1 (RFC 3284, 5.6).
    // Mode 3 adds to the second address copied from (the near cache); mode 6 reads one by its low byte (the same cache).
    const target = new Uint8Array([9, ...source.subarray(40, 44), ...source.subarray(10, 14), 8, ...source.subarray(18, 22), ...source.subarray(40, 46), 7]);
    const patch = vcdiffOf([
      {
        segment: { from: "source", position: 0, length: source.length },
        ops: [
          { code: 163, inst: [], data: [9], addr: vcdiffInt(40) },
          { code: 247, inst: [], data: [8], addr: vcdiffInt(10) },
          { copy: 4, mode: 3, addr: 8 },
          { copy: 6, mode: 6, addr: 40 },
          { code: 2, inst: [], data: [7], addr: [] },
        ],
        target,
      },
    ]);
    assert.deepEqual(applyPatch(source, patch), target);
  });

  it("repeats a copy that overlaps what it writes, and copies from the target made by an earlier window", () => {
    const first = new Uint8Array([0xa, 0xb, 0xa, 0xb, 0xa, 0xb, 0xa, 0xb, 0xa, 0xb]);
    const second = first.subarray(2, 8);
    const patch = vcdiffOf([
      { ops: [{ add: Uint8Array.from([0xa, 0xb]) }, { copy: 8, mode: 0, addr: 0 }], target: first },
      { segment: { from: "target", position: 2, length: 6 }, ops: [{ copy: 6, mode: 0, addr: 0 }], target: second, adler: true },
    ]);
    assert.deepEqual(applyPatch(source, patch), new Uint8Array([...first, ...second]));
  });

  it("skips xdelta3's application header", () => {
    const target = source.subarray(0, 64);
    const patch = vcdiffOf([{ segment: { from: "source", position: 0, length: 64 }, ops: [{ copy: 64, mode: 0, addr: 0 }], target }], { indicator: 4, extra: [3, 0x61, 0x62, 0x63] });
    assert.deepEqual(applyPatch(source, patch), target);
  });

  it("refuses a window whose Adler-32 is not its target's, a segment past the source, and secondary compression", () => {
    const good = vcdiffOf([{ segment: { from: "source", position: 0, length: 64 }, ops: [{ copy: 64, mode: 0, addr: 0 }], target: source.subarray(0, 64), adler: true }]);
    assert.throws(() => applyPatch(bytesOf(4096, 31), good), /Adler-32/);
    const past = vcdiffOf([{ segment: { from: "source", position: 4000, length: 200 }, ops: [{ copy: 200, mode: 0, addr: 0 }], target: new Uint8Array(200) }]);
    assert.throws(() => applyPatch(source, past), /another base|past/);
    assert.throws(() => applyPatch(source, vcdiffOf([], { indicator: 1, extra: [2] })), /secondary compression/);
  });
});

describe("PPF", () => {
  const source = bytesOf(2048, 40);

  it("is told apart by its magic, and writes its records in place (PPF1)", () => {
    const patch = ppfOf(1, [{ offset: 10, bytes: Uint8Array.from([1, 2, 3]) }]);
    assert.equal(patchFormat(patch), "ppf");
    const target = source.slice();
    target.set([1, 2, 3], 10);
    assert.deepEqual(applyPatch(source, patch), target);
  });

  it("refuses a PPF2 made for a file of another size", () => {
    assert.throws(() => applyPatch(source, ppfOf(2, [{ offset: 0, bytes: Uint8Array.from([1]) }], { sourceSize: 4096 })), /4096-byte file/);
    assert.equal(applyPatch(source, ppfOf(2, [{ offset: 0, bytes: Uint8Array.from([1]) }], { sourceSize: 2048 }))[0], 1);
  });

  it("reads PPF3's 64-bit offsets, skips its undo bytes and FILE_ID.DIZ, and grows the file", () => {
    const patch = ppfOf(3, [{ offset: 5, bytes: Uint8Array.from([7, 7]) }, { offset: 2050, bytes: Uint8Array.from([9]) }], { undo: true, diz: "made by a test" });
    const out = applyPatch(source, patch);
    assert.equal(out.length, 2051);
    assert.deepEqual([...out.subarray(5, 7)], [7, 7]);
    assert.equal(out[2050], 9);
    assert.deepEqual(out.subarray(7, 2048), source.subarray(7));
  });
});
