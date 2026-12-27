// Ether's member-name rule, as `archive.list` flags a member `unsafe` (`archiveNameReason`).
//
// The flag is information only: Ether opens a flagged member by index (ether#632). The copy is what
// the test host flags its listings with, so it has to say what Ether says.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import { archiveNameRefusal, BlobStore } from "../src/sources/blob.ts";
import { utf8Decode, utf8Encode } from "../src/sources/bytes.ts";
import { LIBRARY_KEY } from "../src/library.ts";

describe("Ether's member-name rule (archiveNameReason)", () => {
  it("allows a colon, which an older copy of the rule refused", () => {
    // Every one of Amstrad CPC's 54 lost members was a colon, refused by this plugin, not by Ether.
    assert.equal(archiveNameRefusal("Arduventure: Trail of the Blade (1).json"), "");
    assert.equal(archiveNameRefusal("dir/game (1).json"), "");
    assert.equal(archiveNameRefusal("dir/"), "", "one trailing slash is ignored");
  });

  it("flags what Ether flags, in Ether's words", () => {
    assert.equal(archiveNameRefusal("eos\\e.o.s. (455194).json"), "name contains a backslash");
    assert.equal(archiveNameRefusal("a\0b"), "name contains NUL");
    assert.equal(archiveNameRefusal(""), "empty name");
    assert.equal(archiveNameRefusal("/etc/passwd"), "absolute path");
    assert.equal(archiveNameRefusal("C:/x.json"), "absolute path");
    for (const name of ["../x", "a/../b", "a//b", "./a", "a/.", "..", "a//"]) {
      assert.equal(archiveNameRefusal(name), "name contains traversal or noncanonical path segments", name);
    }
    assert.equal(archiveNameRefusal("x".repeat(1025)), "name exceeds 1024 bytes");
    assert.equal(archiveNameRefusal("é".repeat(513)), "name exceeds 1024 bytes", "bytes, not characters");
    assert.equal(archiveNameRefusal("é".repeat(512)), "");
  });
});

describe("flagged members", () => {
  it("are read in the batch like any other member", async () => {
    const doc = (text: string) => utf8Encode(JSON.stringify({ name: text }));
    const zip = zipBuild([
      { name: "ok (1).json", data: doc("one") },
      { name: "set\\flagged (2).json", data: doc("two") },
    ]);
    const host = new MemoryHost({ network: { "https://example.test/dump.zip": { bytes: zip } } });
    const archive = await new BlobStore(host, LIBRARY_KEY).archive("https://example.test/dump.zip", "dump.zip");
    assert.equal(archive.members[1]!.unsafe, true, "listed with Ether's flag");
    const read = await archive.bytesMany(archive.members);
    assert.deepEqual([...read.keys()], [0, 1]);
    assert.equal(JSON.parse(utf8Decode(read.get(1)!)).name, "two");
    assert.deepEqual(host.archiveCalls.filter((call) => call === "read").length, 1, "one batch call");
  });
});
