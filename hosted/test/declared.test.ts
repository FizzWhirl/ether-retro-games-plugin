// The catalogue's accepted digests as a source declares them for Ether v0.4.0 (ether#1331, ADR-0006).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { declaredDigests, declaredFor, declaresDigest, hostCheck, matchedDigests, MAX_DIGESTS } from "../src/sources/declared.ts";

const REDUMP = "77273152a9b3b63e9255e478c796b852b1b0a5f7";
const NO_INTRO = "dc5ee536820c059ddfe700aa8fb20c4f18bf9f3a";

describe("declaring the catalogue's digests on a source", () => {
  it("lower-cases both and pads a short CRC32, which Ether parses as a number", () => {
    assert.deepEqual(declaredDigests({ sha1: " ABCDEF0123456789ABCDEF0123456789ABCDEF01 ", crc32: "0xFF" }), {
      sha1s: ["abcdef0123456789abcdef0123456789abcdef01"],
      crc32s: ["000000ff"],
    });
  });

  it("leaves out a malformed digest, which Ether would read as a mismatch and refuse the right file", () => {
    assert.deepEqual(declaredDigests({ sha1: "abc", crc32: "123456789" }), {});
    assert.deepEqual(declaredDigests({ sha1: "", crc32: "" }), {});
    assert.deepEqual(declaredDigests(undefined), {});
  });

  it("lists every good dump's SHA-1, and no CRC32, which the other dumps' are not known for", () => {
    assert.deepEqual(declaredDigests({ sha1: REDUMP, crc32: "1234abcd", alt: [NO_INTRO.toUpperCase(), REDUMP] }), {
      sha1s: [REDUMP, NO_INTRO],
    });
  });

  it("declares no SHA-1 when the record has none, since a dump listed without one would be refused", () => {
    assert.deepEqual(declaredDigests({ sha1: "", crc32: "1234abcd", alt: [NO_INTRO] }), { crc32s: ["1234abcd"] });
  });

  it("declares at most 64 of a kind, the most Ether takes", () => {
    const alt = Array.from({ length: 80 }, (_, i) => (i + 1).toString(16).padStart(40, "0"));
    const declared = declaredDigests({ sha1: REDUMP, crc32: "1234abcd", alt });
    assert.equal(MAX_DIGESTS, 64);
    assert.equal(declared.sha1s?.length, 64);
    assert.equal(declared.sha1s?.[0], REDUMP, "the record's own dump is never the one cut");
  });

  it("adds the catalogue's size only to a source without one, and only for a game with one dump", () => {
    assert.deepEqual(declaredFor({ crc32: "12345678", size: 10 }, {}), { crc32s: ["12345678"], size: 10 });
    assert.deepEqual(declaredFor({ crc32: "12345678", size: 10 }, { size: 9 }), { crc32s: ["12345678"] });
    assert.deepEqual(declaredFor({ size: 0 }, {}), {});
    assert.deepEqual(declaredFor({ size: null }, {}), {});
    // Another dump's size is not recorded; one `size` would refuse it if it differs.
    assert.deepEqual(declaredFor({ sha1: REDUMP, size: 10, alt: [NO_INTRO] }, {}), { sha1s: [REDUMP, NO_INTRO] });
  });

  it("says a host checks only what is declared", () => {
    assert.equal(declaresDigest({}), false);
    assert.equal(declaresDigest({ crc32s: ["00000000"] }), true);
    assert.equal(hostCheck({}), "");
    assert.match(hostCheck({ sha1s: ["a".repeat(40)] }), /which Ether checks before serving/);
  });
});

describe("declaring the dump a copy matched", () => {
  const part = { sha1: REDUMP, crc32: "1234abcd", size: 900923392, alt: [NO_INTRO] };

  it("declares the catalogue's digests for its own dump, and only the matched SHA-1 for another's", () => {
    assert.deepEqual(matchedDigests(part, part.sha1), { sha1s: [REDUMP], crc32s: ["1234abcd"] });
    // The other dump's CRC-32 is not the catalogue's: declaring it would refuse the right file.
    assert.deepEqual(matchedDigests(part, NO_INTRO), { sha1s: [NO_INTRO] });
  });

  it("declares every accepted dump when the copy's own digest is not known", () => {
    assert.deepEqual(matchedDigests(part, undefined), { sha1s: [REDUMP, NO_INTRO] });
  });
});
