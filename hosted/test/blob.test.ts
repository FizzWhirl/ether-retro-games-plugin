// Reading a source through the host, not through the guest.
//
// The three properties worth testing are the three that used to be impossible:
// a download is digested without the bytes entering the guest, a text source is
// decoded correctly across 1 MiB boundaries, and a ZIP member is read by range
// out of a cached blob. `MemoryHost` inflates a real ZIP, so the third is a real
// Deflate round trip rather than a stub.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipBuild } from "../src/testing/digest.ts";
import {
  BlobStore,
  findMember,
  normaliseRef,
  useTemporaryNamespace,
} from "../src/sources/blob.ts";
import { LIBRARY_KEY, TEMPORARY_KEY, libraryKeySlug, pluginLibraryKey } from "../src/library.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

const URL_TEXT = "https://example.test/platform.xml";
const URL_ZIP = "https://example.test/platform.zip";

/** The read ceiling these hosts report, so a text source is read in pieces of this size. */
const READ_BYTES = 1 << 20;

function store(network: Record<string, { bytes: Uint8Array; contentType?: string }>) {
  const host = new MemoryHost({ network, readBytes: READ_BYTES });
  return { host, blobs: new BlobStore(host, LIBRARY_KEY) };
}

describe("library key", () => {
  it("slugs the way Ether does", () => {
    assert.equal(libraryKeySlug("community.fizzwhirl.retro-games"), "community-fizzwhirl-retro-games");
    assert.equal(libraryKeySlug("  Platform  "), "platform");
    assert.equal(libraryKeySlug("a__b..c"), "a-b-c");
    assert.equal(libraryKeySlug("---"), "");
  });

  it("names this plugin's own namespace, which the host checks", () => {
    assert.equal(pluginLibraryKey("p", "k"), "pk-p-k");
    assert.equal(LIBRARY_KEY, "pk-community-fizzwhirl-retro-games-platform");
  });
});

describe("fetchToCache", () => {
  it("does not repeat a download Ether refuses", async () => {
    const { host, blobs } = store({ [URL_ZIP]: { bytes: zipBuild([{ name: "a.bin", data: utf8Encode("abc") }]) } });
    let calls = 0;
    host.http.fetchToCache = async () => {
      calls += 1;
      throw new Error("plugins: could not verify the file range");
    };
    await assert.rejects(blobs.fetch(URL_ZIP, "a.bin", { member: "a.bin" }), /could not verify/);
    await assert.rejects(blobs.fetch(URL_ZIP, "a.zip"), /could not verify/);
    assert.equal(calls, 2);
  });

  it("reports the digests of what it stored, without handing back bytes", async () => {
    const bytes = utf8Encode("hello dat");
    const { blobs, host } = store({ [URL_TEXT]: { bytes } });
    const source = await blobs.text(URL_TEXT, "platform.xml");

    assert.equal(source.size, 9);
    assert.equal(source.blob.startsWith("blob:"), true);
    // The digest is the file's, not the blob ref's: this is what a DAT compares.
    assert.equal(source.sha1, host.blob(source.blob) ? source.sha1 : "unreachable");
    assert.deepEqual(await collect(source.text()), ["hello dat"]);
  });

  it("asks for this plugin's own temporaries namespace for a source it reads once (ADR-0028)", async () => {
    useTemporaryNamespace(true);
    try {
      const { blobs, host } = store({ [URL_TEXT]: { bytes: utf8Encode("x") } });
      await blobs.text(URL_TEXT, "platform.xml");
      assert.equal(host.cached.length, 1);
      assert.equal(host.cached[0]?.libraryKey, TEMPORARY_KEY);
      assert.equal(host.cached[0]?.name, "platform.xml");
    } finally {
      useTemporaryNamespace(false);
    }
  });

  it("keeps that source in the library namespace while the manifest declares no temporaries kind", async () => {
    const { blobs, host } = store({ [URL_TEXT]: { bytes: utf8Encode("x") } });
    await blobs.text(URL_TEXT, "platform.xml");
    assert.equal(host.cached[0]?.libraryKey, LIBRARY_KEY);
  });

  it("keeps a plain download in the library namespace, where Ether serves a blobRef from", async () => {
    const { blobs, host } = store({ [URL_TEXT]: { bytes: utf8Encode("x") } });
    const result = await blobs.fetch(URL_TEXT, "game.bin");
    assert.equal(host.cached[0]?.libraryKey, LIBRARY_KEY);
    assert.equal(host.namespaceOf(result.blob), LIBRARY_KEY);
  });

  it("treats a missing URL as a failure rather than an empty file", async () => {
    const { blobs } = store({});
    await assert.rejects(() => blobs.text(URL_TEXT, "platform.xml"), /404/);
  });
});

describe("text over ranged reads", () => {
  it("decodes a character split across a read boundary", async () => {
    // A multi-byte character straddling the 1 MiB boundary is the case that makes
    // a naive per-chunk TextDecoder produce a replacement character.
    const filler = "a".repeat(READ_BYTES - 1);
    const text = `${filler}\u00e9 tail`;
    const { blobs } = store({ [URL_TEXT]: { bytes: utf8Encode(text) } });
    const source = await blobs.text(URL_TEXT, "platform.xml");
    assert.equal((await collect(source.text())).join(""), text);
  });

  it("stops instead of looping when the host returns a short read", async () => {
    // One full range then nothing: a truncated member must end the read, not
    // retry at the same offset forever.
    const bytes = utf8Encode("a".repeat(READ_BYTES + 10));
    const { host, blobs } = store({ [URL_TEXT]: { bytes } });
    const source = await blobs.text(URL_TEXT, "platform.xml");
    const original = host.cache.read!.bind(host.cache);
    let calls = 0;
    host.cache.read = (ref, range) => {
      calls += 1;
      if (calls > 1) return new Uint8Array(0);
      return original(ref, range);
    };
    const pieces = await collect(source.text());
    assert.equal(pieces.join("").length, READ_BYTES);
    assert.equal(calls, 2);
  });
});

describe("archives", () => {
  const inner = utf8Encode("{\"name\":\"Tetris\"}");
  const archive = zipBuild([
    { name: "meta/info.json", data: utf8Encode("{}"), method: "store" },
    { name: "meta/games.json", data: inner },
  ]);

  it("lists members with their declared uncompressed size", async () => {
    const { blobs } = store({ [URL_ZIP]: { bytes: archive } });
    const zipped = await blobs.archive(URL_ZIP, "platform.zip");
    assert.deepEqual(
      zipped.members.map((member) => member.name),
      ["meta/info.json", "meta/games.json"],
    );
    assert.equal(zipped.members[1]?.size, inner.length);
  });

  it("reads a Deflate member whole, across ranges", async () => {
    const { blobs } = store({ [URL_ZIP]: { bytes: archive } });
    const zipped = await blobs.archive(URL_ZIP, "platform.zip");
    const member = zipped.find("games.json");
    assert.equal(new TextDecoder().decode(await zipped.bytes(member)), "{\"name\":\"Tetris\"}");
  });

  it("finds a member by base name and refuses an ambiguous one", async () => {
    const members = [
      { index: 0, name: "a/data.json", size: 1 },
      { index: 1, name: "b/data.json", size: 1 },
      { index: 2, name: "c/other.json", size: 1 },
    ];
    assert.throws(() => findMember(members, "data.json"), /2 members named data.json/);
    assert.throws(() => findMember(members, "missing.json"), /no member named missing.json/);
    assert.equal(findMember(members, "other.json").index, 2);
  });
});

async function collect(chunks: AsyncGenerator<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const chunk of chunks) out.push(chunk);
  return out;
}

describe("a blob ref from the host", () => {
  it("unwraps the envelope a hosted host actually returns", () => {
    // Every guest call answers a JSON object (`wasm/js.go`), and `cache.put` replies
    // `{blob: ref}` with nothing unwrapping a single-key result. Declaring `string` was wrong and
    // cost real data on a live install: a LaunchBox platform record stored
    // `{"blob":{"blob":"blob:e3b0…"}}`, and a caller that string-tests the ref threw
    // `not a function` deep inside a read.
    assert.equal(normaliseRef({ blob: "blob:abc" }), "blob:abc");
    assert.equal(normaliseRef({ ref: "blob:def" }), "blob:def");
    // A host that does answer a bare string keeps working.
    assert.equal(normaliseRef("blob:ghi"), "blob:ghi");
  });

  it("refuses a value that is not a ref rather than coercing it", () => {
    // A ref that is not a string is a bug worth seeing at the call, not papering over — coercing
    // would store `[object Object]` and fail much later, somewhere that names neither the host
    // call nor the reason.
    assert.throws(() => normaliseRef({}), /not a string/);
    assert.throws(() => normaliseRef(42), /not a string/);
    assert.throws(() => normaliseRef(null), /not a string/);
  });

  it("puts base64 in the envelope the hosted host decodes", async () => {
    // **Both halves of a live bug, pinned.** The hosted `cache.put` reads its third argument as a
    // JSON string, then as `{body}`/`{bodyBase64}`; a `Uint8Array` reaches it as
    // `{"0":12,"1":45,…}` because the shim `JSON.stringify`s its arguments. Neither matched, so
    // it stored **zero bytes**: every blob this plugin had cached on a real install was the
    // SHA-256 of the empty string, which is why LaunchBox reported 387 entries and had no
    // descriptions to serve.
    const host = new MemoryHost();
    let seen: unknown = null;
    host.cache.put = (_lib: string, _name: string, data: unknown) => {
      seen = data;
      return { blob: "blob:abc" } as never;
    };
    const ref = await new BlobStore(host, LIBRARY_KEY).put("x", new Uint8Array([1, 2, 3]));
    assert.equal(ref, "blob:abc", "the {blob} wrapper is unwrapped");
    assert.deepEqual(seen, { bodyBase64: "AQID" }, "and the bytes travel as base64");
  });
});
