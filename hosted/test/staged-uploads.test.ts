// Uploads on a declared upload route (Ether v0.3.23, ether#856, ADR-0051): Ether stages the body on
// disk and hands the plugin `upload` metadata instead of the bytes, and the plugin keeps saves and
// states in its durable namespace. The request shapes are `frontendadapter/upload.go`'s: a multipart
// body arrives as `files` (each with its field, file name and staged ref) and `fields`; any other body
// as one `blob`.

import { swept } from "./swept.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { configure } from "../src/plugin.ts";
import { dispatch, SIGNED_IN } from "./signed-in.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { saveStore, stateStore } from "../src/intake/keepsakes.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { MAX_STATE_BYTES } from "../src/intake/states.ts";
import { bodyOf } from "./body.ts";

const GAME = FIXTURE_GAMES[0]!;
const md5 = (bytes: Uint8Array): string => createHash("md5").update(bytes).digest("hex");

function noise(length: number, seed = 3): Uint8Array {
  const out = new Uint8Array(length);
  let state = seed;
  for (let i = 0; i < length; i += 1) {
    state = (state * 1103515245 + 12345) >>> 0;
    out[i] = state >>> 24;
  }
  return out;
}

function setup(): MemoryHost {
  const host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  return host;
}

/** A multipart upload as Ether's proxy hands it over: staged files, text fields, no bytes. */
function staged(host: MemoryHost, files: Array<{ field: string; filename: string; bytes: Uint8Array }>, fields: Record<string, string[]> = {}) {
  return {
    contentType: "multipart/form-data; boundary=x",
    upload: {
      contentType: "multipart/form-data; boundary=x",
      files: files.map((file) => host.stage(file.bytes, { field: file.field, filename: file.filename, contentType: "application/octet-stream" })),
      fields,
    },
  };
}

async function served(host: MemoryHost, path: string): Promise<Uint8Array> {
  // **A download reads nothing in the plugin** (ether#882, ADR-0055): the reply names the durable ref
  // and Ether streams it from disk.
  const reads: string[] = [];
  const read = host.cache.read.bind(host.cache);
  host.cache.read = (ref, range) => {
    reads.push(ref);
    return read(ref, range);
  };
  const response = await dispatch({ method: "GET", path });
  host.cache.read = read;
  assert.equal(response.status, 200, path);
  assert.ok(response.blob, "a blob Ether serves");
  assert.match(response.blob!.ref, /^durable:[0-9a-f]{64}$/, "the plugin's own durable ref");
  assert.equal(response.blob!.libraryKey, undefined, "a durable ref is named without a library key");
  assert.deepEqual(reads, [], "no byte of the download passes through the plugin");
  return new Uint8Array(await host.cache.open(response.blob!.ref));
}

describe("a staged save upload", () => {
  it("keeps a PS2-sized memory card durably and serves it back byte for byte", async () => {
    const host = setup();
    const card = noise(8 * 1024 * 1024);
    const response = await dispatch({
      method: "POST",
      path: `/api/saves?rom_id=${GAME.id}&slot=autosave&emulator=pcsx2`,
      ...staged(host, [{ field: "saveFile", filename: "Mcd001.ps2", bytes: card }]),
    });
    const body = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.file_size_bytes, card.length);
    assert.equal(body.content_hash, md5(card), "RomM's MD5, which negotiation compares");
    assert.equal(host.durable.size, 1, "promoted from the staged file");
    assert.deepEqual(await served(host, `/api/saves/${body.id}/content`), card);
  });

  it("is replaced by a PUT, and the old bytes are deleted once nothing names them", async () => {
    const host = setup();
    const first = bodyOf(await dispatch({ method: "POST", path: `/api/saves?rom_id=${GAME.id}`, ...staged(host, [{ field: "saveFile", filename: "game.srm", bytes: noise(8192, 1) }]) }));
    const second = noise(8192, 2);
    const put = await dispatch({ method: "PUT", path: `/api/saves/${first.id}`, ...staged(host, [{ field: "saveFile", filename: "game.srm", bytes: second }]) });
    assert.equal(put.status, 200, JSON.stringify(bodyOf(put)));
    await swept(host);
    assert.equal(host.durable.size, 1, "the first bytes were deleted");
    assert.deepEqual(await served(host, `/api/saves/${first.id}/content`), second);
  });
});

describe("Ether's digests on a staged upload (ether#870)", () => {
  it("records Ether's MD5 and reads no more of the staged file than its first bytes", async () => {
    const host = setup();
    const card = noise(20 * 1024 * 1024, 11);
    let bytesRead = 0;
    const read = host.cache.read.bind(host.cache);
    host.cache.read = (ref, range) => {
      bytesRead += range.length;
      return read(ref, range);
    };
    const upload = staged(host, [{ field: "saveFile", filename: "big.raw", bytes: card }]);
    const response = await dispatch({ method: "POST", path: `/api/saves?rom_id=${GAME.id}`, ...upload });
    const body = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.file_size_bytes, card.length);
    assert.equal(body.content_hash, upload.upload.files[0]!.md5, "the MD5 Ether computed while staging");
    // Four bytes tell a ZIP, which is hashed by what it holds (`intake/zip-hash.ts`), and one that its kept copy is there
    // (`intake/kept-bytes.ts`).
    assert.equal(bytesRead, 5, "a staged file is promoted, not read");
  });

  it("trusts the staged digest, not bytes it never read", async () => {
    const host = setup();
    const upload = staged(host, [{ field: "saveFile", filename: "game.srm", bytes: noise(4096, 4) }]);
    upload.upload.files[0]!.md5 = "0123456789abcdef0123456789abcdef";
    const body = bodyOf(await dispatch({ method: "POST", path: `/api/saves?rom_id=${GAME.id}`, ...upload }));
    assert.equal(body.content_hash, "0123456789abcdef0123456789abcdef");
  });

  it("keeps a raw body over 1 MiB staged, unread, with the name in the query", async () => {
    const host = setup();
    const raw = noise(3 * 1024 * 1024, 12);
    const blob = host.stage(raw, { contentType: "application/octet-stream" });
    const response = await dispatch({
      method: "POST",
      path: `/api/saves?rom_id=${GAME.id}&file_name=raw.sav`,
      contentType: "application/octet-stream",
      upload: { contentType: "application/octet-stream", blob },
    });
    const body = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.content_hash, md5(raw));
    assert.deepEqual(await served(host, `/api/saves/${body.id}/content`), raw);
  });

  it("refuses a state and thumbnail together over the kept limit, before storing anything", async () => {
    const host = setup();
    // The staged size decides: Ether reports it, and the file itself never reaches the plugin.
    const upload = staged(host, [
      { field: "stateFile", filename: "a.state", bytes: new Uint8Array(64) },
      { field: "screenshotFile", filename: "a.png", bytes: new Uint8Array(20) },
    ]);
    upload.upload.files[0]!.size = MAX_STATE_BYTES - 10;
    const response = await dispatch({
      method: "POST",
      path: `/api/states?rom_id=${GAME.id}`,
      ...upload,
    });
    assert.equal(response.status, 413);
    assert.equal(host.durable.size, 0);
  });
});

describe("a staged state upload", () => {
  it("takes a state far over the old 1 MiB, with its thumbnail", async () => {
    const host = setup();
    const state = noise(6 * 1024 * 1024);
    const shot = noise(40_000, 9);
    const response = await dispatch({
      method: "POST",
      path: `/api/states?rom_id=${GAME.id}&emulator=dolphin`,
      ...staged(host, [
        { field: "stateFile", filename: "GQCE52.s01", bytes: state },
        { field: "screenshotFile", filename: "GQCE52.s01.png", bytes: shot },
      ]),
    });
    const body = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.deepEqual(await served(host, `/api/states/${body.id}/content`), state);
    assert.deepEqual(await served(host, `/api/states/${body.id}/screenshot`), shot);
  });

  it("reads a JSON body Ether staged on an upload route, as the bulk delete sends", async () => {
    const host = setup();
    const added = bodyOf(await dispatch({ method: "POST", path: `/api/states?rom_id=${GAME.id}`, ...staged(host, [{ field: "stateFile", filename: "a.state", bytes: noise(1000) }]) }));
    const json = utf8Encode(JSON.stringify({ states: [added.id] }));
    const response = await dispatch({
      method: "POST",
      path: "/api/states/delete",
      contentType: "application/json",
      upload: { contentType: "application/json", blob: host.stage(json, { contentType: "application/json" }) },
    });
    assert.equal(response.status, 200, JSON.stringify(bodyOf(response)));
    assert.deepEqual(bodyOf(response), [added.id]);
    await swept(host);
    assert.equal(host.durable.size, 0, "the state's bytes went with it");
  });
});

describe("bytes a save and a state share", () => {
  it("are one durable blob, deleted only when neither names it", async () => {
    const host = setup();
    const same = noise(4096, 5);
    const save = await saveStore(host, SIGNED_IN).put({ romId: GAME.id, fileName: "x.srm", bytes: same });
    const state = await stateStore(host, SIGNED_IN).add({ romId: GAME.id, platformSlug: GAME.platformSlug, fileName: "x.state", bytes: same });
    assert.equal(save.blob, state.blob);
    assert.equal(host.durable.size, 1);
    await saveStore(host, SIGNED_IN).remove(save.id);
    await swept(host);
    assert.equal(host.durable.size, 1, "the state still names it");
    await stateStore(host, SIGNED_IN).remove(state.id);
    await swept(host);
    assert.equal(host.durable.size, 0);
  });
});
