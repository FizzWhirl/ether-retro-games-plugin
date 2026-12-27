// Names and escaped text, each read by one rule wherever a source is read.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { baseOf, extensionOf, extensionSuffix, splitExtension } from "../src/sources/names.ts";
import { decodeEntities } from "../src/sources/reader.ts";

describe("a file's name", () => {
  it("is the last segment after either slash", () => {
    for (const [path, base] of [["a.bin", "a.bin"], ["d/a.bin", "a.bin"], ["d\\a.bin", "a.bin"], ["d/e\\a.bin", "a.bin"], ["d/", ""], ["", ""]] as const) {
      assert.equal(baseOf(path), base, path);
    }
  });

  it("has the extension after its last dot, and none when the only dot leads", () => {
    for (const [name, stem, extension] of [["Game (v1.1).CUE", "Game (v1.1)", "CUE"], ["game", "game", ""], [".hidden", ".hidden", ""], ["game.", "game", ""]] as const) {
      assert.deepEqual(splitExtension(name), { stem, extension }, name);
      assert.equal(extensionOf(name), extension.toLowerCase(), name);
    }
  });

  it("lends its extension to a new name as written, a folder's dot aside", () => {
    for (const [path, suffix] of [["d/Game.CCD", ".CCD"], ["v1.1/game", ""], ["game", ""]] as const) assert.equal(extensionSuffix(path), suffix, path);
  });
});

describe("escaped text", () => {
  it("is decoded once, and what is not a reference is left", () => {
    for (const [escaped, text] of [
      ["Tom &amp; Co", "Tom & Co"],
      ["&lt;&gt;&quot;&apos;", "<>\"'"],
      ["it&#39;s it&#x27;s it&#X27;s", "it's it's it's"],
      // Decoded twice, this would be a tag.
      ["&amp;lt;b&amp;gt;", "&lt;b&gt;"],
      ["&#128512;", "\u{1f600}"],
      // Past Unicode's last code point, or nothing at all: kept rather than thrown on.
      ["&#x110000; &#0; &unknown; & ;", "&#x110000; &#0; &unknown; & ;"],
    ] as const) assert.equal(decodeEntities(escaped), text, escaped);
  });
});
