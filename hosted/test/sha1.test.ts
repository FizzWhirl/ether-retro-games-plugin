// A SHA-1 in the guest, checked against the published vectors.
//
// The properties worth pinning are the ones a member-by-member verification depends on: the
// answer must not change with how the input is split, and the two padding lengths (a message
// that ends 55 bytes into a block and one that ends 56) must both be right — an off-by-one there
// is invisible for a large file and wrong for a small one, which is exactly the shape of BIOS
// file.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { Sha1, sha1Hex } from "../src/sources/sha1.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

/** FIPS 180-1's own examples, plus the empty string. */
const VECTORS: Array<[string, string]> = [
  ["", "da39a3ee5e6b4b0d3255bfef95601890afd80709"],
  ["abc", "a9993e364706816aba3e25717850c26c9cd0d89d"],
  ["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "84983e441c3bd26ebaae4aa1f95129e5e54670f1"],
  ["a".repeat(1000000), "34aa973cd4c4daa4f61eeb2bdbad27316534016f"],
];

describe("SHA-1", () => {
  for (const [input, expected] of VECTORS) {
    it(`matches the published digest for ${input.length === 0 ? "the empty string" : `${input.length} bytes`}`, () => {
      assert.equal(sha1Hex(utf8Encode(input)), expected);
    });
  }

  it("gives the same answer however the input is split", () => {
    // `archive.open` returns at most 1 MiB per call, so a 3 MiB BIOS arrives in several pieces
    // of whatever size the reader chose. A hasher that only agreed with itself on whole blocks
    // would pass the vectors above and fail on a real file.
    const input = utf8Encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq");
    const whole = sha1Hex(input);
    for (const size of [1, 2, 3, 5, 7, 13, 17, 55, 56, 57, 63, 64, 65]) {
      const hasher = new Sha1();
      for (let offset = 0; offset < input.length; offset += size) {
        hasher.update(input.subarray(offset, Math.min(offset + size, input.length)));
      }
      assert.equal(hasher.digest(), whole, `chunk size ${size}`);
    }
  });

  it("pads correctly either side of a block boundary", () => {
    // 55 bytes leaves room for the terminator and the length in one block; 56 does not, so the
    // padding spills into a second block. Only one of those two lengths is covered by the
    // published vectors.
    for (const length of [54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128]) {
      const bytes = new Uint8Array(length).fill(0x61);
      // Recomputed independently here, so a change to the padding has to be a change in two
      // places rather than one.
      const expected = reference(Buffer.from(bytes));
      assert.equal(sha1Hex(bytes), expected, `${length} bytes`);
    }
  });

  it("refuses to be reused after it has answered", () => {
    const hasher = new Sha1();
    hasher.update(utf8Encode("abc"));
    hasher.digest();
    assert.throws(() => hasher.update(utf8Encode("abc")), /update after digest/);
    assert.throws(() => hasher.digest(), /digest called twice/);
  });
});

/** Node's own SHA-1, for the cases no published vector covers. */
function reference(input: Uint8Array): string {
  return createHash("sha1").update(input).digest("hex");
}

