// UTF-8 and base64 without the platform globals.
//
// The point of these tests is the *fallback* path: Node always has TextEncoder
// and atob, so the hand-written implementations would never run otherwise. Each
// case deletes the global, exercises the local code, and compares with the
// platform's answer where one exists.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  Utf8Decoder,
  base64Decode,
  base64Encode,
  utf8Decode,
  utf8Encode,
} from "../src/sources/bytes.ts";

const globals = globalThis as unknown as Record<string, unknown>;
const saved: Record<string, unknown> = {
  TextEncoder: globals.TextEncoder,
  TextDecoder: globals.TextDecoder,
  atob: globals.atob,
  btoa: globals.btoa,
};

function withoutPlatformCodecs(): void {
  delete globals.TextEncoder;
  delete globals.TextDecoder;
  delete globals.atob;
  delete globals.btoa;
}

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) globals[key] = value;
});

describe("utf8", () => {
  const samples = ["", "ascii only", "Pokémon", "日本語", "🎮 emoji", "mixed ünïcödé 🎮 text"];

  it("matches the platform encoder", () => {
    for (const sample of samples) {
      assert.deepEqual(utf8Encode(sample), new TextEncoder().encode(sample), sample);
    }
  });

  it("matches the platform encoder with no globals", () => {
    const platform = new TextEncoder();
    const expected = samples.map((sample) => platform.encode(sample));
    withoutPlatformCodecs();
    samples.forEach((sample, index) => {
      assert.deepEqual(utf8Encode(sample), expected[index], sample);
    });
  });

  it("round-trips, with and without globals", () => {
    for (const sample of samples) {
      assert.equal(utf8Decode(utf8Encode(sample)), sample);
    }
    withoutPlatformCodecs();
    for (const sample of samples) {
      assert.equal(utf8Decode(utf8Encode(sample)), sample);
    }
  });

  it("replaces an invalid sequence rather than throwing", () => {
    withoutPlatformCodecs();
    assert.equal(utf8Decode(Uint8Array.from([0x61, 0xff, 0x62])), "a\uFFFDb");
  });
});

describe("chunked decoding", () => {
  it("carries a split multi-byte character across chunks", () => {
    withoutPlatformCodecs();
    const encoded = utf8Encode("Pokémon 日本語");
    // Split one byte at a time: every multi-byte sequence is broken.
    const decoder = new Utf8Decoder();
    let text = "";
    for (const byte of encoded) text += decoder.decode(Uint8Array.from([byte]));
    text += decoder.decode(new Uint8Array(0), true);
    assert.equal(text, "Pokémon 日本語");
  });

  it("matches the whole-buffer decode at every split point", () => {
    const text = "Pokémon 日本語 🎮";
    const bytes = utf8Encode(text);
    for (let cut = 0; cut <= bytes.length; cut += 1) {
      const decoder = new Utf8Decoder();
      const first = decoder.decode(bytes.slice(0, cut));
      const second = decoder.decode(bytes.slice(cut), true);
      assert.equal(first + second, text, `split at ${cut}`);
    }
  });

  it("replaces a truncated tail rather than dropping it", () => {
    withoutPlatformCodecs();
    const decoder = new Utf8Decoder();
    // The lead byte and one continuation of a three-byte character, then stop.
    assert.equal(decoder.decode(Uint8Array.from([0x61, 0xe6, 0x97])), "a");
    assert.equal(decoder.decode(new Uint8Array(0), true), "\uFFFD");
  });
});

describe("base64", () => {
  it("matches the platform codec", () => {
    const data = Uint8Array.from({ length: 256 }, (_unused, index) => index);
    assert.equal(base64Encode(data), Buffer.from(data).toString("base64"));
    assert.deepEqual(base64Decode(base64Encode(data)), data);
  });

  it("matches with no globals, including padding lengths", () => {
    withoutPlatformCodecs();
    for (let length = 0; length < 40; length += 1) {
      const data = Uint8Array.from({ length }, (_unused, index) => (index * 37) & 0xff);
      const encoded = base64Encode(data);
      assert.equal(encoded, Buffer.from(data).toString("base64"), `length ${length}`);
      assert.deepEqual(base64Decode(encoded), data, `length ${length}`);
    }
  });

  it("ignores whitespace and newlines in input", () => {
    withoutPlatformCodecs();
    // One logical base64 body with a line break in it, which is how a server
    // that wraps its output at 76 columns sends it.
    assert.deepEqual(base64Decode("YWJj\nZA=="), utf8Encode("abcd"));
  });
});

describe("base64 without the platform globals, at size", () => {
  it("decodes a 37 KiB body quickly enough to be the difference between minutes and hours", () => {
    // **This function was 212 ms per call on a live install.** `for (const char of text)` allocates
    // a string per character inside QuickJS, and a Hasheous dump is thousands of 37 KiB members, so
    // the decode alone dominated a whole ingest even after the host's batch read made the I/O
    // cheap. Ether's own SDK was measured at 157.9 ms for the same pattern.
    //
    // The bound here is deliberately loose — this runs on Node, which is not QuickJS — so the test
    // is a guard against reintroducing an obviously-quadratic shape, not a benchmark. It does catch
    // a per-character string iterator, which is the shape in question.
    const bytes = new Uint8Array(37 * 1024);
    for (let at = 0; at < bytes.length; at += 1) bytes[at] = at & 0xff;
    const encoded = base64Encode(bytes);
    assert.equal(encoded.length, Buffer.from(bytes).toString("base64").length);

    withoutPlatformCodecs();
    const started = Date.now();
    const decoded = base64Decode(encoded);
    const elapsed = Date.now() - started;
    assert.deepEqual(decoded, bytes);
    assert.ok(elapsed < 200, `a 37 KiB decode took ${elapsed} ms`);
  });

  it("still round-trips every length modulo 3, with and without padding", () => {
    withoutPlatformCodecs();
    for (let length = 0; length < 40; length += 1) {
      const bytes = new Uint8Array(length);
      for (let at = 0; at < length; at += 1) bytes[at] = (at * 37 + length) & 0xff;
      const encoded = base64Encode(bytes);
      assert.equal(encoded, Buffer.from(bytes).toString("base64"), `length ${length}`);
      assert.deepEqual(base64Decode(encoded), bytes, `length ${length}`);
    }
  });
});

describe("utf8Decode without a platform decoder", () => {
  it("decodes every width, including astral characters and malformed sequences", () => {
    withoutPlatformCodecs();
    for (const text of [
      "",
      "plain ascii",
      "café — naïve",
      "日本語のテキスト",
      "emoji 🎮 and 𝄞",
      "mixed ascii + é + 日 + 🎮 tail",
    ]) {
      assert.equal(utf8Decode(utf8Encode(text)), text, JSON.stringify(text));
    }
    // A truncated sequence is one replacement, not one per byte, and does not throw.
    assert.equal(utf8Decode(new Uint8Array([0xe6, 0x97])), "\uFFFD");
    assert.equal(utf8Decode(new Uint8Array([0xff])), "\uFFFD");
  });

  it("gets faster than per-byte concatenation for a 37 KiB member", () => {
    // The shape matters: `out += String.fromCharCode(b)` per byte was 445 ms for this size in
    // Ether's engine, which made one 240-member slice take 107 seconds of pure decoding. Node is
    // not that engine, so the bound is loose — it guards against reintroducing per-byte building.
    const bytes = new Uint8Array(37 * 1024);
    for (let at = 0; at < bytes.length; at += 1) bytes[at] = at % 92 === 0 ? 0xc3 : 0x41;
    withoutPlatformCodecs();
    const started = Date.now();
    const text = utf8Decode(bytes);
    const elapsed = Date.now() - started;
    // Slightly under the byte count: each `0xc3` opens a two-byte sequence and eats the
    // following byte, which is the point of the fixture.
    assert.ok(text.length > 36 * 1024, `decoded ${text.length} characters`);
    assert.ok(elapsed < 150, `a 37 KiB decode took ${elapsed} ms`);
  });
});
