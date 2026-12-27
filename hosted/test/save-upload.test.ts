// Save uploads as Grout and Argosy actually send them, through the request shape Ether delivers.
//
// Both clients upload saves as `multipart/form-data`. Ether v0.3.16 cannot hand a non-JSON adapter
// body to a hosted plugin at all (ether#645); v0.3.17 sends the exact bytes in `bodyBase64` with
// the client's `contentType`, and `body` only when the bytes are JSON. The builders below write
// the bytes the clients' own libraries write — Go's `mime/multipart` for Grout v5.4.1.0, OkHttp's
// `MultipartBody` for Argosy v3.0.0-beta.10 — so a framing mistake shows up here, not on a device.

import { saveStore } from "../src/intake/keepsakes.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { configure } from "../src/plugin.ts";
import { dispatch, SIGNED_IN } from "./signed-in.ts";
import { DeviceStore } from "../src/intake/devices.ts";
import { multipartBoundary, parseMultipart } from "../src/romm/saves.ts";
import { requestBody } from "../src/routes/envelope.ts";
import { base64Encode, utf8Encode } from "../src/sources/bytes.ts";
import { bodyOf } from "./body.ts";
import { contentOf } from "./kept-content.ts";

const md5 = (bytes: Uint8Array): string => createHash("md5").update(bytes).digest("hex");

/** Ether's cap on a proxied adapter body (`frontendadapter.MaxRequestBodyBytes`, 1 << 20). */
const MAX_REQUEST_BODY_BYTES = 1 << 20;

/**
 * A save that breaks every lazy parser: NULs, bare and paired CR/LF, a line that looks like a
 * delimiter for a different boundary, high bytes that are not UTF-8, and a trailing CRLF (which a
 * parser that trims "the newline before the boundary" twice would cut off).
 */
const NASTY = concat(
  new Uint8Array([0x00, 0x00, 0xff, 0xfe, 0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0d, 0x0a]),
  utf8Encode("\r\n--not-the-boundary\r\nContent-Disposition: form-data; name=\"x\"\r\n\r\n"),
  new Uint8Array([0xc3, 0x28, 0x80, 0x00, 0x2d, 0x2d, 0x0d, 0x0a]),
);

function concat(...chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Deterministic bytes, with CRs and NULs at their natural rate. */
function noise(length: number, seed = 1): Uint8Array {
  const out = new Uint8Array(length);
  let state = seed >>> 0 || 1;
  for (let i = 0; i < length; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    out[i] = state & 0xff;
  }
  return out;
}

interface FilePart {
  field: string;
  fileName: string;
  bytes: Uint8Array;
  contentType?: string;
}

/**
 * Go's `mime/multipart.Writer` with `CreateFormFile`, as Grout's `UploadSaveWithQuery` and
 * `UpdateSave` use it: a 60-hex-digit random boundary, the first part opened without a leading
 * CRLF, headers in sorted key order, the file name escaped with `\\` and `\"`, and
 * `application/octet-stream` as the part type.
 */
function goMultipart(parts: FilePart[], boundary = "9f1c0e5b7a3d2c4e6f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4"): {
  bytes: Uint8Array;
  contentType: string;
} {
  const escape = (text: string): string => text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const chunks: Uint8Array[] = [];
  parts.forEach((part, index) => {
    chunks.push(
      utf8Encode(
        `${index === 0 ? "" : "\r\n"}--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${escape(part.field)}"; filename="${escape(part.fileName)}"\r\n` +
          `Content-Type: application/octet-stream\r\n\r\n`,
      ),
    );
    chunks.push(part.bytes);
  });
  chunks.push(utf8Encode(`\r\n--${boundary}--\r\n`));
  return { bytes: concat(...chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

/**
 * OkHttp's `MultipartBody` as Retrofit's `@Multipart` builds it for Argosy's `uploadSave*` and
 * `updateSave*`: a UUID boundary, `--boundary` CRLF before every part, the part's own
 * `Content-Type` and `Content-Length`, CRLF after every part body, then `--boundary--` CRLF.
 * `createFormData` percent-encodes `"`, CR and LF in the file name.
 */
function okhttpMultipart(parts: FilePart[], boundary = "3f2b9c1e-7d4a-4b8e-9a61-0c5d2e8f7b13"): {
  bytes: Uint8Array;
  contentType: string;
} {
  const quote = (text: string): string => text.replace(/\n/g, "%0A").replace(/\r/g, "%0D").replace(/"/g, "%22");
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
    chunks.push(
      utf8Encode(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${quote(part.field)}"; filename="${quote(part.fileName)}"\r\n` +
          `Content-Type: ${part.contentType ?? "application/octet-stream"}\r\n` +
          `Content-Length: ${part.bytes.length}\r\n\r\n`,
      ),
    );
    chunks.push(part.bytes);
    chunks.push(utf8Encode("\r\n"));
  }
  chunks.push(utf8Encode(`--${boundary}--\r\n`));
  return { bytes: concat(...chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

/**
 * The request Ether v0.3.17 hands the guest for a non-JSON adapter body (`frontendadapter`
 * `proxyHandler`): `bodyBase64` and `contentType`, no `body`. The forwarded `Content-Type` header
 * rides along too (`forwardedRequestHeaders`).
 */
function v0317(method: string, path: string, body: { bytes: Uint8Array; contentType: string }) {
  return {
    method,
    path,
    headers: { "Content-Type": body.contentType },
    bodyBase64: base64Encode(body.bytes),
    contentType: body.contentType,
  };
}

async function registerDevice(name: string): Promise<string> {
  const response = await dispatch({ method: "POST", path: "/api/devices", body: { name, platform: "android" } });
  return (bodyOf(response) as { device_id: string }).device_id;
}

async function stored(host: MemoryHost, id: number): Promise<Uint8Array | null> {
  return contentOf(host, saveStore(host, SIGNED_IN), id);
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

describe("the multipart parser, on each client's exact framing", () => {
  it("reads Grout's Go mime/multipart body byte for byte", () => {
    const body = goMultipart([{ field: "saveFile", fileName: "Pokémon \"Red\".srm", bytes: NASTY }]);
    const parts = parseMultipart(body.bytes, multipartBoundary(body.contentType)!);
    assert.ok(parts);
    assert.equal(parts.length, 1);
    assert.equal(parts[0]!.name, "saveFile");
    assert.equal(parts[0]!.fileName, 'Pokémon "Red".srm', "Go's backslash escapes and UTF-8 are undone");
    assert.deepEqual(parts[0]!.bytes, NASTY);
  });

  it("reads Argosy's OkHttp body, save and screenshot, byte for byte", () => {
    const shot = noise(300, 7);
    const body = okhttpMultipart([
      { field: "saveFile", fileName: "Zelda.srm", bytes: NASTY },
      { field: "screenshotFile", fileName: "Zelda.png", bytes: shot, contentType: "image/png" },
    ]);
    const parts = parseMultipart(body.bytes, multipartBoundary(body.contentType)!);
    assert.ok(parts);
    assert.deepEqual(
      parts.map((part) => [part.name, part.fileName]),
      [
        ["saveFile", "Zelda.srm"],
        ["screenshotFile", "Zelda.png"],
      ],
    );
    assert.deepEqual(parts[0]!.bytes, NASTY, "the trailing CRLF of the save survives");
    assert.deepEqual(parts[1]!.bytes, shot);
  });

  it("reads the boundary from a content type, quoted or not", () => {
    assert.equal(multipartBoundary("multipart/form-data; boundary=abc"), "abc");
    assert.equal(multipartBoundary('Multipart/Form-Data; charset=utf-8; BOUNDARY="a b:c"'), "a b:c");
    assert.equal(multipartBoundary("multipart/form-data"), null);
    assert.equal(multipartBoundary("application/json"), null);
    assert.equal(multipartBoundary(undefined), null);
  });

  it("refuses a body cut off before its closing delimiter rather than keeping a truncated save", () => {
    const body = goMultipart([{ field: "saveFile", fileName: "a.srm", bytes: noise(64) }]);
    const cut = body.bytes.subarray(0, body.bytes.length - 40);
    assert.equal(parseMultipart(cut, multipartBoundary(body.contentType)!), null);
  });

  it("does not claim a body that is not multipart", () => {
    assert.equal(parseMultipart(utf8Encode('{"rom_id":7}'), "abc"), null);
    assert.equal(parseMultipart(utf8Encode('{"rom_id":7}')), null);
    assert.equal(parseMultipart(new Uint8Array(0)), null);
  });
});

describe("the request body", () => {
  it("takes the text's bytes when the host sent none (an empty body, or a direct call)", () => {
    const body = requestBody({ body: { rom_id: 7 } }, {});
    assert.equal(body.text, '{"rom_id":7}');
    assert.deepEqual(body.bytes, utf8Encode('{"rom_id":7}'));
    assert.deepEqual(requestBody({}, {}).bytes, utf8Encode("{}"));
  });

  it("keeps the parsed body for JSON, with the exact bytes beside it", () => {
    const raw = utf8Encode('{ "saves": [1, 2] }');
    const body = requestBody(
      { body: { saves: [1, 2] }, bodyBase64: base64Encode(raw), contentType: "application/json" },
      {},
    );
    assert.equal(body.text, '{"saves":[1,2]}');
    assert.deepEqual(body.bytes, raw);
    assert.equal(body.contentType, "application/json");
  });

  it("reads a non-JSON body from the bytes alone, and the type from the header when not sent", () => {
    const body = requestBody({ bodyBase64: base64Encode(utf8Encode("plain text")) }, { "content-type": "text/plain" });
    assert.equal(body.text, "plain text");
    assert.equal(body.contentType, "text/plain");
  });
});

describe("POST /api/saves, as Grout's UploadSaveWithQuery sends it on v0.3.17", () => {
  it("stores the exact bytes under the query's slot and emulator, and records the device", async () => {
    const host = new MemoryHost();
    configure({ host });
    const device = await registerDevice("RG35XX");
    const response = await dispatch(
      v0317(
        "POST",
        `/api/saves?rom_id=7&device_id=${device}&emulator=snes9x&slot=default&autocleanup=true&autocleanup_limit=10`,
        goMultipart([{ field: "saveFile", fileName: "Chrono Trigger (USA).srm", bytes: NASTY }]),
      ),
    );
    const saved = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(saved));
    assert.match(saved.file_name, /^Chrono Trigger \(USA\) \[\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3}\]\.srm$/, "RomM's name for a slot version");
    assert.equal(saved.file_name_no_tags, "Chrono Trigger (USA).srm");
    assert.equal(saved.slot, "default");
    assert.equal(saved.emulator, "snes9x");
    assert.equal(saved.file_size_bytes, NASTY.length);
    assert.equal(saved.content_hash, md5(NASTY));
    assert.equal(saved.device_syncs[0]?.device_id, device);
    assert.deepEqual(await stored(host, saved.id), NASTY);
  });

  it("takes a body near Ether's 1 MiB request cap, intact and quickly", async () => {
    const host = new MemoryHost();
    configure({ host });
    const empty = goMultipart([{ field: "saveFile", fileName: "big.sav", bytes: new Uint8Array(0) }]);
    const save = noise(MAX_REQUEST_BODY_BYTES - empty.bytes.length, 42);
    const body = goMultipart([{ field: "saveFile", fileName: "big.sav", bytes: save }]);
    assert.equal(body.bytes.length, MAX_REQUEST_BODY_BYTES, "exactly at the cap Ether still forwards");
    const started = Date.now();
    const response = await dispatch(v0317("POST", "/api/saves?rom_id=7&slot=default", body));
    const elapsed = Date.now() - started;
    const saved = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(saved));
    assert.equal(saved.file_size_bytes, save.length);
    assert.equal(saved.content_hash, md5(save));
    assert.deepEqual(await stored(host, saved.id), save);
    assert.ok(elapsed < 2000, `parsing a 1 MiB upload took ${elapsed} ms`);
  });
});

describe("POST /api/saves, as Argosy's uploadSaveWithDevice sends it on v0.3.17", () => {
  it("stores the save part and ignores the screenshot", async () => {
    const host = new MemoryHost();
    configure({ host });
    const device = await registerDevice("Retroid");
    const response = await dispatch(
      v0317(
        "POST",
        `/api/saves?rom_id=7&emulator=retroarch-snes9x&device_id=${device}&overwrite=false&slot=autosave&autocleanup=true&autocleanup_limit=5`,
        okhttpMultipart([
          { field: "saveFile", fileName: "Zelda.srm", bytes: NASTY },
          { field: "screenshotFile", fileName: "Zelda.png", bytes: noise(500, 3), contentType: "image/png" },
        ]),
      ),
    );
    const saved = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(saved));
    assert.equal(saved.file_name_no_tags, "Zelda.srm");
    assert.equal(saved.slot, "autosave");
    // Argosy names a save's device by looking this id up in `device_syncs`.
    assert.equal(saved.origin_device_id, device);
    const other = await registerDevice("RG35XX");
    const replaced = bodyOf(await dispatch(v0317("PUT", `/api/saves/${saved.id}?device_id=${other}`, okhttpMultipart([{ field: "saveFile", fileName: "Zelda.srm", bytes: NASTY }]))));
    assert.equal(replaced.origin_device_id, device, "replaced bytes leave the origin, as in RomM");
    assert.deepEqual(await stored(host, saved.id), NASTY);
    assert.equal((await saveStore(host, SIGNED_IN).list()).length, 1, "the screenshot is not stored as a save");
  });

  it("answers 400 for a multipart body that is malformed, names no boundary, or has no save part", async () => {
    configure({ host: new MemoryHost() });
    const good = okhttpMultipart([{ field: "saveFile", fileName: "a.srm", bytes: noise(32) }]);
    const truncated = { ...good, bytes: good.bytes.subarray(0, good.bytes.length - 20) };
    const noBoundary = { bytes: good.bytes, contentType: "multipart/form-data" };
    const onlyShot = okhttpMultipart([{ field: "screenshotFile", fileName: "a.png", bytes: noise(16) }]);
    for (const body of [truncated, noBoundary, onlyShot]) {
      const response = await dispatch(v0317("POST", "/api/saves?rom_id=7", body));
      assert.equal(response.status, 400, JSON.stringify(bodyOf(response)));
    }
  });
});

describe("RomM's overwrite rule, from a device", () => {
  const upload = (device: string, bytes: Uint8Array, extra = "") =>
    dispatch(
      v0317(
        "POST",
        `/api/saves?rom_id=7&device_id=${device}&slot=autosave${extra}`,
        okhttpMultipart([{ field: "saveFile", fileName: "game.srm", bytes }]),
      ),
    );

  it("refuses a device that never saw the slot's newest save, unless it says overwrite", async () => {
    configure({ host: new MemoryHost() });
    const first = await registerDevice("A");
    const second = await registerDevice("B");
    assert.equal((await upload(first, noise(16, 1))).status, 200, "an empty slot takes any upload");

    const refused = await upload(second, noise(16, 2), "&overwrite=false");
    assert.equal(refused.status, 409);
    assert.equal(bodyOf(refused).detail, "Slot has a newer save since your last sync");

    assert.equal((await upload(second, noise(16, 2), "&overwrite=true")).status, 200);
  });

  it("keeps the slot's earlier versions, ten with autocleanup, for a client to go back to", async () => {
    const host = new MemoryHost();
    configure({ host });
    const device = await registerDevice("A");
    for (let i = 1; i <= 12; i += 1) {
      assert.equal((await upload(device, noise(16, i), "&autocleanup=true&autocleanup_limit=10")).status, 200);
    }
    const listed = bodyOf(await dispatch({ method: "GET", path: "/api/saves", query: { rom_id: "7", device_id: device } })) as Array<{ id: number; content_hash: string }>;
    assert.deepEqual(listed.map((save) => save.content_hash), Array.from({ length: 10 }, (_, i) => md5(noise(16, 12 - i))), "newest first");
    assert.deepEqual(await stored(host, listed[9]!.id), noise(16, 3), "an earlier version is still its own bytes");
    // Going back to one uploads bytes the slot holds: that version becomes the newest, and none is added.
    const back = bodyOf(await upload(device, noise(16, 3), "&overwrite=true"));
    assert.equal(back.id, listed[9]!.id);
    const after = bodyOf(await dispatch({ method: "GET", path: "/api/saves", query: { rom_id: "7" } })) as Array<{ id: number }>;
    assert.equal(after.length, 10);
    assert.equal(after[0]!.id, back.id);
  });

  it("lets a device re-upload a slot it is in step with, and refuses it once another device moved on", async () => {
    configure({ host: new MemoryHost() });
    const first = await registerDevice("A");
    const second = await registerDevice("B");
    assert.equal((await upload(first, noise(16, 1))).status, 200);
    await tick();
    assert.equal((await upload(first, noise(16, 3))).status, 200, "its own upload is its baseline");
    await tick();
    assert.equal((await upload(second, noise(16, 4), "&overwrite=true")).status, 200);
    await tick();
    assert.equal((await upload(first, noise(16, 5))).status, 409, "B's save is newer than A's last sync");
  });

  it("accepts the device once it has downloaded the newer save", async () => {
    configure({ host: new MemoryHost() });
    const first = await registerDevice("A");
    const second = await registerDevice("B");
    const saved = bodyOf(await upload(first, noise(16, 1)));
    await tick();
    assert.equal(
      (await dispatch({ method: "POST", path: `/api/saves/${saved.id}/downloaded`, body: { device_id: second } })).status,
      200,
    );
    assert.equal((await upload(second, noise(16, 2))).status, 200);
  });

  it("applies no slot check to an upload without a device, as RomM does", async () => {
    configure({ host: new MemoryHost() });
    const first = await registerDevice("A");
    assert.equal((await upload(first, noise(16, 1))).status, 200);
    const anonymous = await dispatch(
      v0317("POST", "/api/saves?rom_id=7&slot=autosave", okhttpMultipart([{ field: "saveFile", fileName: "game.srm", bytes: noise(8) }])),
    );
    assert.equal(anonymous.status, 200);
  });
});

describe("PUT /api/saves/{id}", () => {
  it("replaces the bytes in place for Grout's UpdateSave, keeping name, slot and emulator", async () => {
    const host = new MemoryHost();
    configure({ host });
    const created = bodyOf(
      await dispatch(
        v0317(
          "POST",
          "/api/saves?rom_id=7&emulator=snes9x&slot=default",
          goMultipart([{ field: "saveFile", fileName: "game.srm", bytes: noise(64, 1) }]),
        ),
      ),
    );
    await tick();
    const response = await dispatch(
      v0317("PUT", `/api/saves/${created.id}`, goMultipart([{ field: "saveFile", fileName: "renamed-locally.srm", bytes: NASTY }])),
    );
    const updated = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(updated));
    assert.equal(updated.id, created.id);
    assert.equal(updated.file_name, created.file_name, "RomM writes under the save's own name");
    assert.equal(updated.slot, "default");
    assert.equal(updated.emulator, "snes9x");
    assert.equal(updated.content_hash, md5(NASTY));
    assert.notEqual(updated.updated_at, created.updated_at);
    assert.deepEqual(await stored(host, created.id), NASTY);
    assert.equal((await saveStore(host, SIGNED_IN).list()).length, 1);
  });

  it("marks the device synced for Argosy's updateSaveWithDevice, with its hash as baseline", async () => {
    const host = new MemoryHost();
    configure({ host });
    const device = await registerDevice("Retroid");
    const created = bodyOf(
      await dispatch(
        v0317("POST", `/api/saves?rom_id=7&slot=autosave`, okhttpMultipart([{ field: "saveFile", fileName: "z.srm", bytes: noise(8) }])),
      ),
    );
    const response = await dispatch(
      v0317(
        "PUT",
        `/api/saves/${created.id}?device_id=${device}&slot=autosave`,
        okhttpMultipart([
          { field: "saveFile", fileName: "z.srm", bytes: NASTY },
          { field: "screenshotFile", fileName: "z.png", bytes: noise(40), contentType: "image/png" },
        ]),
      ),
    );
    const updated = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(updated));
    const marks = await new DeviceStore(host.kv, SIGNED_IN).syncedBy({ id: created.id, updatedAt: "", contentHash: "" });
    assert.equal(marks[0]?.deviceId, device);
    assert.equal(marks[0]?.lastSynced, updated.updated_at);
    assert.equal(marks[0]?.lastSyncHash, md5(NASTY));
  });

  it("is stored though the plugin's storage has no room to note the device's sync, and does not conflict with itself", async () => {
    const host = new MemoryHost();
    configure({ host });
    const device = await registerDevice("Retroid");
    const upload = (bytes: Uint8Array) => v0317("POST", `/api/saves?rom_id=7&slot=autosave&device_id=${device}`, okhttpMultipart([{ field: "saveFile", fileName: "z.srm", bytes }]));
    host.kvQuotaKeys = (await host.kv.list("")).length + 1;
    const first = await dispatch(upload(noise(8)));
    assert.equal(first.status, 200, JSON.stringify(bodyOf(first)));
    assert.deepEqual(bodyOf(first).device_syncs.map((sync: { device_id: string; is_current: boolean }) => [sync.device_id, sync.is_current]), [[device, true]]);
    assert.equal((await dispatch(upload(noise(8)))).status, 200, "sent again");
    host.kvQuotaKeys += 1;
    const next = await dispatch(upload(NASTY));
    assert.equal(next.status, 200, "the device's own newer save is no conflict");
    const put = await dispatch(v0317("PUT", `/api/saves/${bodyOf(next).id}?device_id=${device}`, okhttpMultipart([{ field: "saveFile", fileName: "z.srm", bytes: noise(9) }])));
    assert.equal(put.status, 200, JSON.stringify(bodyOf(put)));
  });

  it("is a 404 for a missing save or an unknown device", async () => {
    configure({ host: new MemoryHost() });
    const body = goMultipart([{ field: "saveFile", fileName: "a.srm", bytes: noise(8) }]);
    assert.equal((await dispatch(v0317("PUT", "/api/saves/99", body))).status, 404);
    const created = bodyOf(await dispatch(v0317("POST", "/api/saves?rom_id=7", body)));
    assert.equal((await dispatch(v0317("PUT", `/api/saves/${created.id}?device_id=nope`, body))).status, 404);
  });
});

describe("on Ether v0.3.16, which sends no exact bytes", () => {
  it("still takes a JSON upload with base64 data, as before", async () => {
    const host = new MemoryHost();
    configure({ host });
    const response = await dispatch({
      method: "POST",
      path: "/api/saves",
      headers: { "Content-Type": "application/json" },
      body: { rom_id: 7, file_name: "game.srm", slot: "default", data: base64Encode(NASTY) },
    });
    const saved = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(saved));
    assert.deepEqual(await stored(host, saved.id), NASTY);
  });

  it("answers the same JSON upload the same way when v0.3.17 adds the bytes beside it", async () => {
    const host = new MemoryHost();
    configure({ host });
    const json = { rom_id: 7, file_name: "game.srm", data: base64Encode(NASTY) };
    const response = await dispatch({
      method: "POST",
      path: "/api/saves",
      body: json,
      bodyBase64: base64Encode(utf8Encode(JSON.stringify(json))),
      contentType: "application/json",
    });
    const saved = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(saved));
    assert.deepEqual(await stored(host, saved.id), NASTY);
  });

  it("reads a v0.3.17 raw octet-stream upload from the exact bytes", async () => {
    const host = new MemoryHost();
    configure({ host });
    const response = await dispatch(
      v0317("POST", "/api/saves?rom_id=7&file_name=raw.srm", { bytes: NASTY, contentType: "application/octet-stream" }),
    );
    const saved = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(saved));
    assert.deepEqual(await stored(host, saved.id), NASTY);
  });
});
