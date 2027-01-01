// Save files.
//
// The properties worth pinning are the ones a sync depends on: a re-upload updates
// rather than duplicates, the hash changes when the bytes do, and a full save store
// refuses a write instead of silently dropping one. Losing a save is the only
// unrecoverable thing this plugin can do.

import { swept } from "./swept.ts";
import { saveStore, screenshotStore } from "../src/intake/keepsakes.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { configure } from "../src/plugin.ts";
import { VIEWER, dispatch, SIGNED_IN } from "./signed-in.ts";
import {
  contentHash,
  MAX_SAVE_BYTES,
  MAX_SLOT_VERSIONS,
  SaveError,
  SaveStore,
  savePayload,
} from "../src/intake/saves.ts";
import { parseMultipart } from "../src/romm/saves.ts";
import { base64Decode, base64Encode, utf8Encode } from "../src/sources/bytes.ts";
import { splitExtension } from "../src/sources/names.ts";
import { bodyOf } from "./body.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { platformId } from "../src/romm/payload.ts";
import { contentOf } from "./kept-content.ts";

const SRM = utf8Encode("battery save bytes");

function store(): { host: MemoryHost; saves: SaveStore } {
  const host = new MemoryHost();
  return { host, saves: saveStore(host, SIGNED_IN) };
}

describe("base64", () => {
  it("round-trips every length, including the padding cases", () => {
    for (let length = 0; length <= 9; length += 1) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 37 + 11) & 0xff);
      assert.deepEqual(base64Decode(base64Encode(bytes)), bytes, `length ${length}`);
    }
  });

  it("produces what a standard decoder expects", () => {
    // Cross-checked against the host's own decoder rather than against itself.
    assert.equal(base64Encode(utf8Encode("hello")), Buffer.from("hello").toString("base64"));
  });
});

describe("the content hash", () => {
  it("changes when the bytes change", () => {
    assert.notEqual(contentHash(utf8Encode("a")), contentHash(utf8Encode("b")));
  });

  it("is stable for the same bytes", () => {
    assert.equal(contentHash(SRM), contentHash(Uint8Array.from(SRM)));
  });

  it("is RomM's: the MD5 of the file, which is what a client compares it with", () => {
    // Cross-checked against the host's own MD5, not against itself.
    assert.equal(contentHash(SRM), createHash("md5").update(SRM).digest("hex"));
  });
});

describe("the file name split", () => {
  it("splits the last dot, not the first", () => {
    assert.deepEqual(splitExtension("game.v1.srm"), { stem: "game.v1", extension: "srm" });
  });

  it("keeps a name with no extension whole", () => {
    assert.deepEqual(splitExtension("save"), { stem: "save", extension: "" });
  });

  it("does not treat a leading dot as an extension", () => {
    assert.deepEqual(splitExtension(".hidden"), { stem: ".hidden", extension: "" });
  });
});

describe("storing a save", () => {
  it("keeps the bytes and reports them back", async () => {
    const { host, saves } = store();
    const record = await saves.put({ romId: 7, fileName: "game.srm", bytes: SRM });
    assert.equal(record.size, SRM.length);
    assert.deepEqual(await contentOf(host, saves, record.id), SRM);
  });

  it("replaces rather than duplicates when the same file is re-uploaded", async () => {
    const { saves } = store();
    const first = await saves.put({ romId: 7, fileName: "game.srm", bytes: SRM });
    const second = await saves.put({ romId: 7, fileName: "game.srm", bytes: utf8Encode("newer save") });

    assert.equal(second.id, first.id, "a client re-uploading expects an update");
    assert.equal(second.createdAt, first.createdAt, "the original write time survives");
    assert.equal((await saves.list()).length, 1);
  });

  it("treats a different slot as a different save", async () => {
    const { saves } = store();
    await saves.put({ romId: 7, fileName: "game.srm", bytes: SRM, slot: "1" });
    await saves.put({ romId: 7, fileName: "game.srm", bytes: SRM, slot: "2" });
    assert.equal((await saves.list(7)).length, 2);
  });

  it("keeps a version per upload to a named slot, and the same bytes once", async () => {
    const { host, saves } = store();
    const now = () => new Date("2026-12-23T10:15:00.123Z");
    const first = await saves.put({ romId: 7, fileName: "game.srm", bytes: SRM, slot: "autosave", now });
    assert.equal(first.fileName, "game [2026-12-23_10-15-00-123].srm");
    const second = await saves.put({ romId: 7, fileName: "game.srm", bytes: utf8Encode("newer"), slot: "autosave", now });
    assert.notEqual(second.id, first.id);
    assert.ok(second.updatedAt > first.updatedAt, "newer by its time, even in one millisecond");
    assert.deepEqual(await saves.put({ romId: 7, fileName: "game.srm", bytes: utf8Encode("newer"), slot: "autosave" }), second, "the newest sent again changes nothing");
    const back = await saves.put({ romId: 7, fileName: "game.srm", bytes: SRM, slot: "autosave" });
    assert.equal(back.id, first.id);
    assert.equal((await saves.list(7))[0]!.id, first.id, "an earlier version sent again is the newest");
    assert.equal(host.durable.size, 2);
  });

  it("prunes one emulator's versions without touching another's, or a save without a slot", async () => {
    const { host, saves } = store();
    await saves.put({ romId: 7, fileName: "game.srm", bytes: utf8Encode("plain a"), slot: "" });
    await saves.put({ romId: 7, fileName: "other.srm", bytes: utf8Encode("plain b"), slot: "" });
    await saves.put({ romId: 7, fileName: "game.srm", bytes: utf8Encode("other core"), slot: "autosave", emulator: "b" });
    for (let i = 0; i < 5; i += 1) {
      await saves.put({ romId: 7, fileName: "game.srm", bytes: utf8Encode(`v${i}`), slot: "autosave", emulator: "a", keep: 2 });
    }
    const kept = await saves.list(7);
    assert.equal(kept.filter((save) => save.emulator === "a").length, 2);
    assert.equal(kept.length, 5);
    await swept(host);
    assert.equal(host.durable.size, 5, "a pruned version's bytes go with it");
    for (let i = 0; i < 15; i += 1) await saves.put({ romId: 8, fileName: "g.srm", bytes: utf8Encode(`w${i}`), slot: "mine" });
    assert.equal((await saves.list(8)).length, MAX_SLOT_VERSIONS, "the most a slot keeps, asked or not");
  });

  it("drops the oldest superseded versions rather than refuse a save", async () => {
    const { host, saves } = store();
    host.durableQuotaBytes = 100 * 1024;
    const block = (n: number) => new Uint8Array(30 * 1024).fill(n);
    for (const n of [1, 2, 3]) await saves.put({ romId: 7, fileName: "a.srm", bytes: block(n), slot: "autosave" });
    await saves.put({ romId: 8, fileName: "b.srm", bytes: block(4), slot: "autosave" });
    assert.deepEqual((await saves.list(7)).map((save) => save.contentHash), [contentHash(block(3)), contentHash(block(2))]);
    await saves.put({ romId: 9, fileName: "c.srm", bytes: block(5), slot: "autosave" });
    await assert.rejects(() => saves.put({ romId: 10, fileName: "d.srm", bytes: block(6), slot: "autosave" }), /full/, "a slot's newest is never dropped");
    assert.equal((await saves.list()).length, 3);
  });

  it("refuses an empty file, a name that is only a path, and a bad rom id", async () => {
    const { saves } = store();
    await assert.rejects(() => saves.put({ romId: 7, fileName: "a.srm", bytes: new Uint8Array(0) }), SaveError);
    for (const fileName of ["..", ".", "saves/", "  "]) {
      await assert.rejects(() => saves.put({ romId: 7, fileName, bytes: SRM }), /needs a file name/, fileName);
    }
    await assert.rejects(() => saves.put({ romId: 0, fileName: "a.srm", bytes: SRM }), /positive rom id/);
  });

  it("keeps a name's own dots, and only the last part of a path, as RomM does", async () => {
    // A ".." anywhere in the name was refused, so a game with an ellipsis in its title never synced.
    const { host, saves } = store();
    assert.equal((await saves.put({ romId: 7, fileName: "Wait... What.srm", bytes: SRM })).fileName, "Wait... What.srm");
    assert.equal((await saves.put({ romId: 7, fileName: "../etc/passwd", bytes: SRM })).fileName, "passwd");
    const shot = await screenshotStore(host, SIGNED_IN).put({ romId: 7, platformSlug: "gb", fileName: "Wait... What.png", bytes: SRM });
    assert.equal(shot.fileName, "Wait... What.png");
  });

  it("refuses a save larger than the door limit, naming it", async () => {
    // By its staged size: a save this large never passes through the plugin as bytes.
    const { host, saves } = store();
    const staged = { ...host.stage(SRM), size: MAX_SAVE_BYTES + 1 };
    await assert.rejects(() => saves.put({ romId: 7, fileName: "a.srm", staged }), /may be at most/);
  });

  it("answers 507 when Ether's durable storage is full, instead of truncating", async () => {
    // **One pool, and it is Ether's** (ADR-0056): saves and states share the 1 GiB durable namespace,
    // and the plugin keeps no budget of its own for saves, so Ether's refusal is the limit.
    const { host, saves } = store();
    host.durableQuotaBytes = 100 * 1024;
    await saves.put({ romId: 1, fileName: "a.srm", bytes: new Uint8Array(60 * 1024).fill(1) });
    await assert.rejects(
      () => saves.put({ romId: 2, fileName: "b.srm", bytes: new Uint8Array(60 * 1024).fill(2) }),
      (caught: unknown) => caught instanceof SaveError && caught.status === 507 && /full/.test(caught.message),
    );
    assert.equal((await saves.list()).length, 1, "what was stored stays");
  });

  it("gives both of the owner's limits as Ether reports them, since either can be the one reached", async () => {
    const { host, saves } = store();
    host.durableQuotaBytes = 10;
    await assert.rejects(
      () => saves.put({ romId: 1, fileName: "a.srm", bytes: SRM }),
      (caught: unknown) => caught instanceof SaveError && /0\.0 MiB of 0\.0 MiB/.test(caught.message) && /0 of 10,000 files/.test(caught.message) && /Limits/.test(caught.message),
    );
  });

  it("keeps the old copy when a replacement does not fit beside it", async () => {
    // The new copy is stored before the old is dropped (ADR-0056), so at a full pool the replacement
    // is refused and the save the device last synced is still there.
    const { host, saves } = store();
    host.durableQuotaBytes = 100 * 1024;
    const old = new Uint8Array(60 * 1024).fill(1);
    const first = await saves.put({ romId: 1, fileName: "a.srm", bytes: old });
    await assert.rejects(
      () => saves.put({ romId: 1, fileName: "a.srm", bytes: new Uint8Array(50 * 1024).fill(4) }),
      (caught: unknown) => caught instanceof SaveError && caught.status === 507,
    );
    assert.deepEqual(await contentOf(host, saves, first.id), old);
    assert.equal(host.durable.size, 1);
  });

  it("drops no version for a save that would not fit even so", async () => {
    // It dropped every earlier version first, then refused the upload all the same.
    const { host, saves } = store();
    host.durableQuotaBytes = 600;
    for (let n = 0; n < 5; n += 1) await saves.put({ romId: 1, fileName: "g.srm", slot: "autosave", bytes: new Uint8Array(100).fill(n) });
    await assert.rejects(saves.put({ romId: 2, fileName: "big.srm", bytes: new Uint8Array(5000) }), { status: 507 });
    assert.equal((await saves.list(1)).length, 5);
  });

  it("does not count on a version whose bytes something else names", async () => {
    const { host, saves } = store();
    host.durableQuotaBytes = 300;
    const shared = new Uint8Array(100).fill(1);
    await saves.put({ romId: 1, fileName: "g.srm", slot: "autosave", bytes: shared });
    await saves.put({ romId: 1, fileName: "g.srm", slot: "autosave", bytes: new Uint8Array(100).fill(2) });
    await saves.put({ romId: 3, fileName: "same.srm", bytes: shared });
    await assert.rejects(saves.put({ romId: 2, fileName: "big.srm", bytes: new Uint8Array(150) }), { status: 507 });
    assert.equal((await saves.list(1)).length, 2);
  });

  it("replaces a save when the new copy fits beside the old one, and frees the old", async () => {
    const { host, saves } = store();
    host.durableQuotaBytes = 100 * 1024;
    await saves.put({ romId: 1, fileName: "a.srm", bytes: new Uint8Array(60 * 1024).fill(1) });
    await saves.put({ romId: 1, fileName: "a.srm", bytes: new Uint8Array(30 * 1024).fill(3) });
    assert.deepEqual((await saves.list()).map((save) => save.size), [30 * 1024]);
    await swept(host);
    assert.equal(host.durable.size, 1, "the old bytes were deleted");
  });
});

describe("updating a device", () => {
  /** Register one device and answer its id. */
  async function register(): Promise<string> {
    configure({ host: new MemoryHost() });
    const created = bodyOf(
      await dispatch({
        method: "POST",
        path: "/api/devices",
        body: JSON.stringify({ name: "Anbernic", platform: "linux", client: "argosy" }),
        headers: {},
      }),
    ) as { id?: string; device_id?: string };
    const id = created.id ?? created.device_id;
    assert.ok(id, "registration must return an id");
    return id!;
  }

  it("answers PUT rather than 405, updating the row in place", async () => {
    // **This route answered 405**, and a 405 is the worst answer for a client that sends it on
    // every heartbeat: `docs/client-landscape.md` records Argosy hitting exactly that, after
    // which its install routes fell through to a 404 and pairing looked half-broken.
    const id = await register();
    const response = await dispatch({
      method: "PUT",
      path: `/api/devices/${id}`,
      body: JSON.stringify({ name: "Anbernic RG35XX", platform: "linux", client: "argosy" }),
      headers: {},
    });
    assert.notEqual(response.status, 405, "a heartbeat update must not be refused");
    const updated = bodyOf(response) as { name?: string; id?: string };
    assert.equal(updated.name, "Anbernic RG35XX");
    assert.equal(updated.id ?? (updated as { device_id?: string }).device_id, id, "the same row");
  });

  it("cannot be used to create a different device", async () => {
    // The path id wins over the body: an update that named another id would let a client write
    // over a device it does not own.
    const id = await register();
    await dispatch({
      method: "PUT",
      path: `/api/devices/${id}`,
      body: JSON.stringify({ id: "someone-else", name: "Impostor", platform: "linux" }),
      headers: {},
    });
    const listed = bodyOf(await dispatch({ method: "GET", path: "/api/devices", headers: {} })) as Array<{
      id: string;
      name: string;
    }>;
    assert.equal(listed.length, 1, "no second device may appear");
    assert.equal(listed[0]!.id, id);
  });

  it("restores a device it does not know under the path id, as Argosy only PUTs its capabilities", async () => {
    configure({ host: new MemoryHost() });
    const response = await dispatch({
      method: "PUT",
      path: "/api/devices/nope",
      body: JSON.stringify({ capabilities: { remote_install: true } }),
      headers: {},
    });
    assert.equal(response.status, 200, response.body);
    assert.equal((bodyOf(response) as { id: string }).id, "nope");
  });

  it("keeps a device's name and platform when a PUT carries neither", async () => {
    configure({ host: new MemoryHost() });
    const created = bodyOf(await dispatch({ method: "POST", path: "/api/devices", body: JSON.stringify({ name: "Pixel", platform: "android" }), headers: {} })) as { id: string };
    const put = await dispatch({ method: "PUT", path: `/api/devices/${created.id}`, body: JSON.stringify({ capabilities: { remote_install: true } }), headers: {} });
    const device = bodyOf(put) as { name: string; platform: string };
    assert.equal(device.name, "Pixel");
    assert.equal(device.platform, "android");
  });
  it("keeps a device's name when Argosy 3.16.2's update names none", async () => {
    configure({ host: new MemoryHost() });
    const created = bodyOf(await dispatch({ method: "POST", path: "/api/devices", body: JSON.stringify({ name: "Living room", platform: "android" }), headers: {} })) as { id: string };
    const put = await dispatch({
      method: "PUT",
      path: `/api/devices/${created.id}`,
      body: JSON.stringify({ platform: "android", client: "argosy", client_version: "3.16.2", sync_mode: "api" }),
      headers: {},
    });
    const device = bodyOf(put) as { name: string; client_version: string };
    assert.equal(device.name, "Living room");
    assert.equal(device.client_version, "3.16.2");
  });
});

describe("a multipart upload, which is what real clients send", () => {
  const BOUNDARY = "----EtherBoundary7MA4YWxkTrZu0gW";

  /** Build a body the way a client's `@Multipart` call does, with CRLF framing. */
  function multipart(parts: Array<{ name: string; fileName?: string; body: Uint8Array }>): Uint8Array {
    const chunks: Uint8Array[] = [];
    for (const part of parts) {
      const disposition =
        `Content-Disposition: form-data; name="${part.name}"` +
        (part.fileName === undefined ? "" : `; filename="${part.fileName}"`);
      chunks.push(utf8Encode(`--${BOUNDARY}\r\n${disposition}\r\n\r\n`));
      chunks.push(part.body);
      chunks.push(utf8Encode("\r\n"));
    }
    chunks.push(utf8Encode(`--${BOUNDARY}--\r\n`));
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  it("splits a saveFile part out of the body", () => {
    const body = multipart([
      { name: "rom_id", body: utf8Encode("42") },
      { name: "saveFile", fileName: "game.srm", body: SRM },
    ]);
    const parts = parseMultipart(body);
    assert.ok(parts !== null, "a body starting with -- is multipart");
    const file = parts!.find((part) => part.name === "saveFile");
    assert.ok(file !== undefined);
    assert.equal(file!.fileName, "game.srm");
    assert.deepEqual(file!.bytes, SRM, "the file bytes must survive byte for byte");
    assert.equal(
      decodeField(parts!, "rom_id"),
      "42",
      "a text field is read from its own part",
    );
  });

  it("keeps a binary part intact, which decoding the body as text would not", () => {
    // A save is arbitrary bytes. Decoding the whole body as UTF-8 first replaces every invalid
    // sequence with U+FFFD and the save is silently corrupted — the kind of damage a client only
    // notices when the game fails to load.
    const binary = new Uint8Array([0x00, 0xff, 0xfe, 0x80, 0x0d, 0x0a, 0x7f, 0xc3, 0x28]);
    const body = multipart([{ name: "saveFile", fileName: "raw.srm", body: binary }]);
    const parts = parseMultipart(body);
    assert.ok(parts !== null);
    assert.deepEqual(parts![0]!.bytes, binary);
  });

  it("does not claim a body that is not multipart", () => {
    // The parser must never steal a JSON or raw upload: those work today.
    assert.equal(parseMultipart(utf8Encode('{"rom_id":7}')), null);
    assert.equal(parseMultipart(new Uint8Array(0)), null);
    assert.equal(parseMultipart(utf8Encode("plain raw bytes")), null);
  });

  it("reads a save posted as multipart end to end", async () => {
    configure({ host: new MemoryHost() });
    const body = multipart([
      { name: "rom_id", body: utf8Encode("7") },
      { name: "saveFile", fileName: "game.srm", body: SRM },
    ]);
    const response = await dispatch({
      method: "POST",
      path: "/api/saves",
      bodyBase64: base64Encode(body),
      headers: {},
    });
    const created = bodyOf(response) as { id?: number; file_name?: string };
    assert.equal(response.status, 200, JSON.stringify(created));
    assert.equal(created.file_name, "game.srm");
  });
});

/** A text field's value, decoded for an assertion. */
function decodeField(parts: ReturnType<typeof parseMultipart> & object, name: string): string {
  const found = parts.find((part) => part.name === name);
  if (found === undefined) return "";
  return String.fromCharCode(...found.bytes);
}

describe("listing and summarising", () => {
  it("filters by game and reports the true total", async () => {
    const { saves } = store();
    await saves.put({ romId: 7, fileName: "a.srm", bytes: SRM });
    await saves.put({ romId: 7, fileName: "b.srm", bytes: SRM, slot: "2" });
    await saves.put({ romId: 8, fileName: "c.srm", bytes: SRM });

    assert.equal((await saves.list(7)).length, 2);
    assert.equal((await saves.list()).length, 3);
  });

  it("summarises per slot, which is what a client asks before syncing", async () => {
    const { saves } = store();
    await saves.put({ romId: 7, fileName: "a.srm", bytes: SRM, slot: "1" });
    await saves.put({ romId: 7, fileName: "b.srm", bytes: utf8Encode("a later version"), slot: "1" });
    await saves.put({ romId: 7, fileName: "c.srm", bytes: SRM, slot: "2" });

    const summary = await saves.summary(7);
    assert.equal(summary.total, 3);
    assert.deepEqual(
      summary.slots.map((slot) => [slot.slot, slot.count, slot.latest.fileName.slice(0, 1)]),
      [
        ["1", 2, "b"],
        ["2", 1, "c"],
      ],
    );
  });

  it("reports an empty summary for a game with none, rather than failing", async () => {
    const { saves } = store();
    assert.deepEqual(await saves.summary(404), { total: 0, slots: [] });
  });

  it("reports the payload keys a client reads", async () => {
    const { saves } = store();
    const record = await saves.put({ romId: 7, fileName: "game.srm", bytes: SRM, emulator: "retroarch" });
    const payload = savePayload(record);
    assert.equal(payload.file_name_no_ext, "game");
    assert.equal(payload.file_extension, "srm");
    assert.equal(payload.download_path, `/api/saves/${record.id}/content`);
    assert.equal(payload.emulator, "retroarch");
    assert.deepEqual(payload.device_syncs, [], "no device table, so no claim of one");
  });
});

describe("removing", () => {
  it("deletes the record", async () => {
    const { saves } = store();
    const record = await saves.put({ romId: 7, fileName: "a.srm", bytes: SRM });
    assert.equal(await saves.remove(record.id), true);
    assert.equal(await saves.get(record.id), null);
    assert.deepEqual(await saves.ids(), []);
  });

  it("reports a missing save as not removed", async () => {
    const { saves } = store();
    assert.equal(await saves.remove(999), false);
  });
});

describe("the routes", () => {
  it("answers the list as a bare array, which is what RomM, Grout and Argosy all use", async () => {
    // RomM's `get_saves` returns `list[SaveSchema]`; Grout's `decodeSaveList` fails on anything
    // but a top-level array, and Argosy decodes `List<RomMSave>`. The envelope this route once
    // answered was readable by neither.
    configure({ host: new MemoryHost() });
    const response = await dispatch({ method: "GET", path: "/api/saves" });
    assert.equal(response.status, 200);
    assert.deepEqual(bodyOf(response), []);
  });

  it("uploads base64 JSON and serves the bytes themselves back", async () => {
    // **The content route is a file**, as RomM's `FileResponse` is: both clients write the body
    // to disk as the save. It is answered as a cached blob Ether streams, never a JSON document.
    const host = new MemoryHost();
    configure({ host });
    const created = await dispatch({
      method: "POST",
      path: "/api/saves",
      body: { rom_id: 7, file_name: "game.srm", data: base64Encode(SRM), emulator: "retroarch" },
    });
    assert.equal(created.status, 200, created.body);
    const record = bodyOf(created) as { id: number };

    const fetched = await dispatch({ method: "GET", path: `/api/saves/${record.id}/content` });
    assert.equal(fetched.status, 200);
    assert.ok(fetched.blob, "the bytes are a blob Ether serves, not a body");
    assert.equal(fetched.blob!.memberIndex, undefined, "the whole blob, not a member of one");
    // **The durable ref itself** (ether#882, ADR-0055): Ether streams it from disk, so nothing is
    // copied through the plugin and no library key is named.
    assert.match(fetched.blob!.ref, /^durable:[0-9a-f]{64}$/);
    assert.equal(fetched.blob!.libraryKey, undefined);
    assert.match(fetched.headers?.["Content-Disposition"] ?? "", /game\.srm/);
    assert.deepEqual(new Uint8Array(await host.cache.open(fetched.blob!.ref)), SRM);
    // Grout's legacy download path is the same file.
    const legacy = await dispatch({ method: "GET", path: `/api/saves/${record.id}/download` });
    assert.equal(legacy.blob?.ref, fetched.blob!.ref);
  });

  it("deletes several saves at once and answers the ids it removed", async () => {
    configure({ host: new MemoryHost() });
    const ids: number[] = [];
    for (const romId of [7, 8]) {
      const created = await dispatch({
        method: "POST",
        path: "/api/saves",
        body: { rom_id: romId, file_name: `g${romId}.srm`, data: base64Encode(SRM) },
      });
      ids.push((bodyOf(created) as { id: number }).id);
    }
    const response = await dispatch({
      method: "POST",
      path: "/api/saves/delete",
      body: JSON.stringify({ saves: [ids[0], 999] }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(bodyOf(response), [ids[0]], "an id that names nothing is skipped, not an error");
    const left = bodyOf(await dispatch({ method: "GET", path: "/api/saves" })) as Array<{ id: number }>;
    assert.deepEqual(left.map((save) => save.id), [ids[1]]);
  });

  it("names the missing field rather than failing at decode time", async () => {
    configure({ host: new MemoryHost() });
    const missing = await dispatch({ method: "POST", path: "/api/saves", body: { file_name: "a.srm" } });
    assert.equal(missing.status, 400);
    // The body is a JSON value now, so the reason is in `detail` rather than in a JSON string.
    assert.match((bodyOf(missing) as { detail: string }).detail, /rom_id/);

    const noData = await dispatch({ method: "POST", path: "/api/saves", body: { rom_id: 7, file_name: "a.srm" } });
    assert.equal(noData.status, 400);
    assert.match((bodyOf(noData) as { detail: string }).detail, /base64 data/);
  });

  it("accepts a raw body with the name in the query", async () => {
    configure({ host: new MemoryHost() });
    // The adapter transport is JSON-shaped, so a "raw" upload still arrives base64.
    const created = await dispatch({
      method: "POST",
      path: `/api/saves?rom_id=7&file_name=game.srm`,
      headers: { "content-type": "application/octet-stream" },
      body: base64Encode(SRM),
    });
    assert.equal(created.status, 200, created.body);
  });

  it("filters the list by rom_id", async () => {
    configure({ host: new MemoryHost() });
    for (const romId of [7, 8]) {
      await dispatch({ method: "POST", path: "/api/saves", body: { rom_id: romId, file_name: `g${romId}.srm`, data: base64Encode(SRM) } });
    }
    const response = await dispatch({ method: "GET", path: "/api/saves?rom_id=7" });
    const body = bodyOf(response) as Array<{ rom_id: number }>;
    assert.equal(body.length, 1);
    assert.equal(body[0]?.rom_id, 7);

    const scoped = bodyOf(await dispatch({ method: "GET", path: "/api/saves?rom_ids=8,9" })) as Array<{ rom_id: number }>;
    assert.deepEqual(scoped.map((save) => save.rom_id), [8], "rom_ids narrows to the set named");
  });

  it("filters the list by platform_id, through each save's game", async () => {
    // Argosy lists a platform's saves this way; ignoring the filter answered every save.
    configure({ host: new MemoryHost(), catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
    const gb = FIXTURE_GAMES.find((game) => game.platformSlug === "gb")!;
    const snes = FIXTURE_GAMES.find((game) => game.platformSlug === "snes")!;
    for (const game of [gb, snes]) {
      await dispatch({ method: "POST", path: "/api/saves", body: { rom_id: game.id, file_name: `${game.id}.srm`, data: base64Encode(SRM) } });
    }
    const response = await dispatch({ method: "GET", path: `/api/saves?platform_id=${platformId("gb")}` });
    const body = bodyOf(response) as Array<{ rom_id: number }>;
    assert.deepEqual(body.map((save) => save.rom_id), [gb.id]);
  });

  it("answers summary before a client decides to sync", async () => {
    configure({ host: new MemoryHost() });
    await dispatch({ method: "POST", path: "/api/saves", body: { rom_id: 7, file_name: "a.srm", data: base64Encode(SRM) } });
    const response = await dispatch({ method: "GET", path: "/api/saves/summary?rom_id=7" });
    assert.equal(response.status, 200);
    const body = bodyOf(response) as { total_count: number; slots: unknown[] };
    assert.equal(body.total_count, 1);
    assert.equal(body.slots.length, 1);
  });

  it("404s a save that is not there, for every id route", async () => {
    configure({ host: new MemoryHost() });
    for (const path of ["/api/saves/999", "/api/saves/999/content", "/api/saves/999/download"]) {
      const response = await dispatch({ method: "GET", path });
      assert.equal(response.status, 404, path);
    }
  });

  it("deletes a save and then reports it gone", async () => {
    configure({ host: new MemoryHost() });
    const created = await dispatch({ method: "POST", path: "/api/saves", body: { rom_id: 7, file_name: "a.srm", data: base64Encode(SRM) } });
    const record = bodyOf(created) as { id: number };

    assert.equal((await dispatch({ method: "DELETE", path: `/api/saves/${record.id}` })).status, 200);
    assert.equal((await dispatch({ method: "GET", path: `/api/saves/${record.id}` })).status, 404);
  });

  it("does not let /summary be parsed as an id", async () => {
    configure({ host: new MemoryHost() });
    // The id pattern is digits only, so this is the regression guard for route order.
    const response = await dispatch({ method: "GET", path: "/api/saves/summary?rom_id=7" });
    assert.equal(response.status, 200);
  });
});

describe("a save the durable namespace has no room for", () => {
  it("is refused with Ether's reason, and nothing is written", async () => {
    const host = new MemoryHost();
    const put = host.cache.put.bind(host.cache);
    host.cache.put = (key, name, data, options) => {
      if (options?.durable === true) throw new Error("quota_exceeded: plugins: quota exceeded");
      return put(key, name, data, options);
    };
    const store = saveStore(host, SIGNED_IN);
    await assert.rejects(
      store.put({ romId: 1, fileName: "game.srm", bytes: new Uint8Array(8_192).fill(7) }),
      (caught: unknown) => caught instanceof SaveError && caught.status === 507 && /durable storage is full/.test(caught.message),
    );
    assert.equal((await store.list()).length, 0, "nothing was written");
  });

  it("keeps the bytes out of KV, in the durable namespace", async () => {
    const host = new MemoryHost();
    const saved = await saveStore(host, SIGNED_IN).put({ romId: 1, fileName: "game.srm", bytes: new Uint8Array(8_192).fill(7) });
    assert.match(saved.blob, /^durable:[0-9a-f]{64}$/);
    assert.equal(host.durable.size, 1);
    assert.ok((await host.kv.get(`save:v3:record:${VIEWER}:${saved.id}`))!.length < 1_000, "the record holds a ref, not the bytes");
  });
});
