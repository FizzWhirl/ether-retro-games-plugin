// What a host data call actually returns in the guest, and why it mattered.
//
// This file exists because of a defect that survived 719 tests and a real install: the guest
// prelude (`internal/plugins/wasm/js.go`, `servicePrelude`) defines `cache.open`, `cache.read` and
// `archive.open` as thin JSON calls, and the Go side answers a data range with
// `{bodyBase64, size}` — never a `Uint8Array`. The plugin's own `Host` interface promised bytes,
// the memory host really returned bytes, so every test passed; on Ether a 410 KB DAT parsed as
// "the file is empty" because `object.length` is `undefined` and the decoder produced nothing.
//
// The tests below feed the **guest's** envelope through the real readers, which is the shape
// that arrives from Ether.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { base64Encode, toBytes, utf8Decode, utf8Encode } from "../src/sources/bytes.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { parseDat } from "../src/sources/dat.ts";
import type { Host } from "../src/host.ts";

const MAME = `<?xml version="1.0"?>
<!DOCTYPE softwarelist SYSTEM "softwarelist.dtd">
<softwarelist name="amiga" description="Commodore Amiga">
  <software name="agony">
    <description>Agony</description>
    <part name="flop1" interface="floppy_3_5">
      <dataarea name="flop" size="901120">
        <rom name="agony" size="901120" crc="0badf00d" sha1="aabbccddeeff00112233445566778899aabbccdd"/>
      </dataarea>
    </part>
  </software>
</softwarelist>
`;

/**
 * A host whose data services answer the way the guest's do: `{bodyBase64, size}`.
 *
 * Only these three calls differ from `MemoryHost`; everything else is the real in-memory
 * implementation, so this tests the plugin and not a mock of it.
 */
function guestShapedHost(bytes: Uint8Array): Host {
  const blobRef: string = "blob:guest";
  const envelope = (data: Uint8Array) => ({ bodyBase64: base64Encode(data), size: data.length });
  return {
    kv: {
      get: () => null,
      put: () => undefined,
      delete: () => undefined,
      list: () => [],
      usage: () => ({ bytes: 0, keys: 0, quotaBytes: 50 << 20, quotaKeys: 10_000 }),
    },
    http: {
      fetch: () => ({ status: 200, headers: {}, body: "" }),
      fetchMany: () => [],
      fetchToCache: () => {
        throw new Error("not used here");
      },
      hash: () => {
        throw new Error("not used here");
      },
    },
    cache: {
      put: () => blobRef,
      open: () => envelope(bytes) as unknown as Uint8Array,
      read: (_ref, range) =>
        envelope(bytes.subarray(range.offset, range.offset + range.length)) as unknown as Uint8Array,
      delete: () => null,
      stat: () => {
        throw new Error("not used here");
      },
      usage: () => ({ bytes: 0, files: 0, quotaBytes: 0, quotaFiles: 0 }),
    },
    archive: {
      list: () => [{ index: 0, name: "metadata.xml", size: bytes.length }],
      open: (_ref, _member, range) =>
        envelope(bytes.subarray(range.offset, range.offset + range.length)) as unknown as Uint8Array,
      read: () => [],
      extract: () => {
        throw new Error("not used here");
      },
    },
    kinds: {
      upsert: (_kind, items) => ({ accepted: items.length, added: items.length, updated: 0, unchanged: 0 }),
      delete: () => undefined,
      visible: (_kind, ids) => ids,
    },
    runtime: { limits: () => ({ readBytes: 8 << 20 }) },
    frontend: {
      streamURL: () => ({ url: "https://ether.test/x" }),
      quickConnect: { initiate: () => ({ code: "", secret: "", expiresAt: "" }), poll: () => ({ status: "expired" }) },
      exchangeCode: () => ({ token: "" }),
    },
  };
}

describe("toBytes", () => {
  it("passes a real byte array through", () => {
    const bytes = utf8Encode("Tetris");
    assert.equal(toBytes(bytes), bytes);
  });

  it("decodes the guest's {bodyBase64, size} envelope", () => {
    const envelope = { bodyBase64: "VGV0cmlz", size: 6 };
    assert.equal(utf8Decode(toBytes(envelope)), "Tetris");
  });

  it("accepts the text envelope http.fetch returns", () => {
    assert.equal(utf8Decode(toBytes({ body: "Tetris" })), "Tetris");
  });

  it("refuses a shape it cannot read instead of returning nothing", () => {
    // An empty answer from a byte service looks exactly like "this source had no data", which is
    // the diagnosis that cost a real install: the source was fine, the read was not.
    assert.throws(() => toBytes(undefined), /is not bytes/);
    assert.throws(() => toBytes({ size: 12 }), /is not bytes/);
  });
});

describe("reading a blob the way the guest answers", () => {
  it("decodes a cached blob through cache.read", async () => {
    const bytes = utf8Encode(MAME);
    const blobs = new BlobStore(guestShapedHost(bytes), "pk-ether-test-roms");
    let text = "";
    for await (const chunk of blobs.readText("blob:guest", bytes.length)) text += chunk;
    assert.equal(text, MAME);
  });

  it("parses a DAT read from a guest-shaped blob", async () => {
    // The end-to-end form of the defect: this produced zero records on a real host.
    const bytes = utf8Encode(MAME);
    const blobs = new BlobStore(guestShapedHost(bytes), "pk-ether-test-roms");
    const records: string[] = [];
    const parsed = await parseDat(
      blobs.readText("blob:guest", bytes.length),
      { platformSlug: "amiga", onRecord: (record: { romName: string }) => records.push(record.romName) } as never,
      "amiga",
    );
    assert.equal(parsed.records, 1);
    assert.deepEqual(records, ["agony"]);
  });

  it("reads an archive member the way the guest answers", async () => {
    const bytes = utf8Encode(MAME);
    const blobs = new BlobStore(guestShapedHost(bytes), "pk-ether-test-roms");
    const member = { index: 0, name: "metadata.xml", size: bytes.length };
    let text = "";
    for await (const chunk of blobs.readMemberText("blob:guest", member)) text += chunk;
    assert.equal(text, MAME);
  });
});

describe("the host boundary's own shapes", () => {
  it("turns a null kv.list answer into an empty array", async () => {
    // Go's nil `[]string` marshals to JSON `null`, and a fresh plugin has no keys to list. Every
    // caller here treats the answer as an array, so the raw value produced
    // `cannot read property 'length' of null` — measured on the first page load of a real install,
    // in exactly the state a new install is in.
    const global = globalThis as unknown as { ether?: unknown };
    const before = global.ether;
    global.ether = {
      kv: {
        get: () => null,
        put: () => undefined,
        delete: () => undefined,
        list: () => null,
      },
    };
    try {
      const { etherHost } = await import("../src/host.ts");
      const host = etherHost();
      assert.deepEqual(await host.kv.list("anything"), []);
    } finally {
      global.ether = before;
    }
  });

  it("leaves every other service exactly as Ether provides it", async () => {
    const global = globalThis as unknown as { ether?: unknown };
    const before = global.ether;
    const marker = { tag: "folders" };
    global.ether = { kv: { list: () => [], get: () => null, put: () => undefined, delete: () => undefined }, folders: marker };
    try {
      const { etherHost } = await import("../src/host.ts");
      const host = etherHost() as unknown as { folders?: unknown };
      assert.equal(host.folders, marker, "a service Ether adds later must not be dropped");
    } finally {
      global.ether = before;
    }
  });
});
