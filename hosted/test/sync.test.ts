// Save-sync negotiation.
//
// Grout v5.4.1 negotiates before every save sync and has no fallback, so what matters is that the
// plan is RomM 5.4.1's: pairing on (rom_id, slot), MD5 equality as "identical", a device's sync mark
// as the baseline that turns timestamp noise into a single direction, and the session lifecycle
// Grout closes. The end-to-end cases drive the routes the way Grout does (`cmd/validation`,
// `saves/flow.go`): register, negotiate, upload with its query parameters, negotiate again.

import { saveStore } from "../src/intake/keepsakes.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { configure } from "../src/plugin.ts";
import { VIEWER, dispatch, SIGNED_IN, signedInAs } from "./signed-in.ts";
import { md5Hex } from "../src/intake/md5.ts";
import { type SaveRecord } from "../src/intake/saves.ts";
import { DeviceStore, type SyncMark } from "../src/intake/devices.ts";
import {
  compareSaveState,
  MAX_SESSIONS,
  planSync,
  SyncSessionStore,
  SyncStoreFull,
  timeOf,
  type ClientSave,
} from "../src/intake/sync.ts";
import { keepFormerIds } from "../src/sources/former-ids.ts";
import { base64Encode, utf8Encode } from "../src/sources/bytes.ts";
import { bodyOf } from "./body.ts";

const md5 = (bytes: Uint8Array): string => createHash("md5").update(bytes).digest("hex");

describe("md5", () => {
  it("matches the host's MD5 at every padding boundary", () => {
    for (const length of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 121, 1000, 70_000]) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 131 + 7) & 0xff);
      assert.equal(md5Hex(bytes), md5(bytes), `length ${length}`);
    }
  });
});

describe("timeOf", () => {
  it("reads Go's nanosecond, offset timestamps", () => {
    assert.equal(timeOf("2026-11-20T10:00:00.123456789+13:00"), Date.parse("2026-11-19T21:00:00.123Z"));
    assert.equal(timeOf("2026-11-20T10:00:00Z"), Date.parse("2026-11-20T10:00:00Z"));
  });

  it("reads a time with no zone as UTC, as RomM does", () => {
    assert.equal(timeOf("2026-11-20T10:00:00"), Date.parse("2026-11-20T10:00:00Z"));
  });

  it("answers NaN for something that is not a time", () => {
    assert.ok(Number.isNaN(timeOf("yesterday")));
  });
});

describe("compareSaveState", () => {
  const base = {
    clientHash: "c",
    clientUpdatedAt: 2_000,
    serverHash: "s",
    serverUpdatedAt: 2_000,
    lastSyncedAt: null,
    lastSyncHash: null,
    lastSyncServerHash: null,
  };

  it("calls equal hashes identical, whatever the timestamps say", () => {
    assert.equal(compareSaveState({ ...base, clientHash: "x", serverHash: "x", clientUpdatedAt: 9_000 }).action, "no_op");
  });

  it("lets the newer side win when the device never synced", () => {
    assert.equal(compareSaveState({ ...base, clientUpdatedAt: 3_000 }).action, "upload");
    assert.equal(compareSaveState({ ...base, serverUpdatedAt: 3_000 }).action, "download");
    assert.equal(compareSaveState(base).action, "conflict", "same time, different bytes");
  });

  it("uses the baseline to prove a side unchanged, so a moved timestamp is not a conflict", () => {
    const synced = { ...base, lastSyncedAt: 1_000, clientUpdatedAt: 3_000, serverUpdatedAt: 3_000 };
    assert.equal(compareSaveState(synced).action, "conflict", "both moved and nothing proves either unchanged");
    assert.equal(compareSaveState({ ...synced, lastSyncHash: "c" }).action, "download", "client still holds the baseline");
    assert.equal(compareSaveState({ ...synced, lastSyncServerHash: "s" }).action, "upload", "server still holds the baseline");
    assert.equal(compareSaveState({ ...synced, clientUpdatedAt: 500, serverUpdatedAt: 500 }).action, "no_op");
  });
});

describe("planSync", () => {
  function server(overrides: Partial<SaveRecord> & { id: number }): SaveRecord {
    return {
      viewer: VIEWER,
      romId: 7,
      fileName: "game [2026-11-01].srm",
      emulator: "snes9x",
      slot: "autosave",
      size: 4,
      contentHash: "server-hash",
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
      blob: "durable:" + "0".repeat(64),
      ...overrides,
    };
  }
  function client(overrides: Partial<ClientSave> = {}): ClientSave {
    return {
      romId: 7,
      fileName: "game.srm",
      slot: "autosave",
      emulator: "snes9x",
      contentHash: "client-hash",
      updatedAt: Date.parse("2026-11-02T00:00:00Z"),
      ...overrides,
    };
  }
  const none = new Map<number, SyncMark>();

  it("plans an upload for a save the server has never seen", () => {
    const plan = planSync({ clientSaves: [client({ fileName: "validator.srm", slot: null })], serverSaves: [], marks: none });
    assert.deepEqual(
      plan.operations.map((op) => [op.action, op.file_name, op.save_id]),
      [["upload", "validator.srm", null]],
    );
  });

  it("pairs on (rom_id, slot), not on the file name the server tagged", () => {
    const plan = planSync({
      clientSaves: [client({ contentHash: "server-hash" })],
      serverSaves: [server({ id: 1 })],
      marks: none,
    });
    assert.equal(plan.operations[0]?.action, "no_op");
    assert.equal(plan.operations[0]?.save_id, 1);
    assert.deepEqual(plan.identical, [{ saveId: 1, contentHash: "server-hash", syncedAt: "2026-11-01T00:00:00.000Z" }]);
  });

  it("does not record identical content the baseline already holds", () => {
    const marks = new Map([[1, { deviceId: "d", lastSynced: "2026-11-01T00:00:00.000Z", lastSyncHash: "server-hash", lastSyncServerHash: "server-hash" }]]);
    const plan = planSync({ clientSaves: [client({ contentHash: "server-hash" })], serverSaves: [server({ id: 1 })], marks });
    assert.deepEqual(plan.identical, []);
  });

  it("downloads to an unchanged device after another took the slot back to an earlier version", () => {
    // RomM's `compare_on_channel`: the client holds a version the slot has moved on from.
    const v2 = server({ id: 2, contentHash: "v2", updatedAt: "2026-11-02T00:00:00.000Z" });
    const v1 = server({ id: 1, contentHash: "v1", updatedAt: "2026-11-03T00:00:00.000Z" });
    const mark = (at: string, hash: string): SyncMark => ({ deviceId: "b", lastSynced: at, lastSyncHash: hash, lastSyncServerHash: hash });
    const onV2 = mark(v2.updatedAt, "v2");
    const holding = client({ contentHash: "v2", updatedAt: Date.parse("2026-11-04T00:00:00Z") });
    for (const marks of [new Map([[2, onV2]]), new Map([[1, mark("2026-11-01T00:00:00.000Z", "v1")], [2, onV2]])]) {
      assert.equal(planSync({ clientSaves: [holding], serverSaves: [v1, v2], marks }).operations[0]?.action, "download");
    }
    const edited = client({ contentHash: "v2 and more", updatedAt: Date.parse("2026-11-04T00:00:00Z") });
    const both = new Map([[1, mark("2026-11-01T00:00:00.000Z", "v1")], [2, onV2]]);
    assert.equal(planSync({ clientSaves: [edited], serverSaves: [v1, v2], marks: both }).operations[0]?.action, "conflict", "it built on v2, and the slot went back to v1");
    const synced = new Map([[1, mark(v1.updatedAt, "v1")], [2, onV2]]);
    assert.equal(planSync({ clientSaves: [holding], serverSaves: [v1, v2], marks: synced }).operations[0]?.action, "upload", "an old save put back on a device that had the newest");
  });

  it("never pairs a slotless client save, even with identical bytes on the server", () => {
    const plan = planSync({
      clientSaves: [client({ slot: null, contentHash: "server-hash" })],
      serverSaves: [server({ id: 1 })],
      marks: none,
    });
    assert.deepEqual(
      plan.operations.map((op) => op.action),
      ["upload", "download"],
      "the slotless save uploads; the slotted server save is offered as unlisted",
    );
  });

  it("uses only the newest server save in a slot", () => {
    const plan = planSync({
      clientSaves: [],
      serverSaves: [server({ id: 1 }), server({ id: 2, updatedAt: "2026-11-05T00:00:00.000Z" })],
      marks: none,
    });
    assert.deepEqual(
      plan.operations.map((op) => [op.action, op.save_id]),
      [["download", 2]],
    );
  });

  it("reads a device's mark on an earlier version as its baseline", () => {
    const old = server({ id: 1, contentHash: "v1" });
    const head = server({ id: 2, contentHash: "v2", updatedAt: "2026-11-05T00:00:00.000Z" });
    const marks = new Map([[1, { deviceId: "d", lastSynced: old.updatedAt, lastSyncHash: "v1", lastSyncServerHash: "v1" }]]);
    const plan = (contentHash: string, held: Map<number, SyncMark>) =>
      planSync({ clientSaves: [client({ contentHash, updatedAt: Date.parse("2026-11-09T00:00:00Z") })], serverSaves: [old, head], marks: held }).operations.map((op) => [op.action, op.save_id]);
    assert.deepEqual(plan("v1", marks), [["download", 2]], "unchanged on the device");
    assert.deepEqual(plan("mine", marks), [["conflict", 2]], "both moved on");
    assert.deepEqual(plan("v1", none), [["download", 2]], "an earlier version is behind, whatever its time");
    const own = new Map([[2, { deviceId: "d", lastSynced: head.updatedAt, lastSyncHash: "v2", lastSyncServerHash: "v2" }]]);
    assert.deepEqual(plan("v1", own), [["upload", 2]], "a device in step that went back to an earlier version means it");
  });

  it("leaves alone a server save this device synced and then deleted, unless asked to restore", () => {
    const marks = new Map([[1, { deviceId: "d", lastSynced: "2026-11-01T00:00:00.000Z" }]]);
    assert.deepEqual(planSync({ clientSaves: [], serverSaves: [server({ id: 1 })], marks }).operations, []);
    const restored = planSync({ clientSaves: [], serverSaves: [server({ id: 1 })], marks, restoreUnlisted: true });
    assert.equal(restored.operations[0]?.action, "download");
  });

  it("offers a synced save again once the server copy changed", () => {
    const marks = new Map([[1, { deviceId: "d", lastSynced: "2026-10-01T00:00:00.000Z" }]]);
    const plan = planSync({ clientSaves: [], serverSaves: [server({ id: 1 })], marks });
    assert.equal(plan.operations[0]?.reason, "Server save updated since last sync, not present on client");
  });

  it("scopes downloads to rom_ids plus the ROMs the client sent saves for", () => {
    const serverSaves = [server({ id: 1, romId: 7 }), server({ id: 2, romId: 8 }), server({ id: 3, romId: 9 })];
    const plan = planSync({ clientSaves: [client({ romId: 9, contentHash: "server-hash" })], serverSaves, marks: none, romIds: [8] });
    assert.deepEqual(
      plan.operations.map((op) => [op.action, op.rom_id]).sort(),
      [
        ["download", 8],
        ["no_op", 9],
      ],
    );
  });

  it("pairs only saves from the emulators the client names", () => {
    const plan = planSync({
      clientSaves: [client()],
      serverSaves: [server({ id: 1, emulator: "bsnes" })],
      marks: none,
      emulators: ["snes9x"],
    });
    assert.deepEqual(
      plan.operations.map((op) => op.action),
      ["upload"],
    );
  });
});

describe("the session store", () => {
  it("opens, completes once, and refuses a second completion", async () => {
    const sessions = new SyncSessionStore(new MemoryHost().kv, SIGNED_IN);
    const opened = await sessions.open("dev-1", 2);
    assert.equal(opened.status, "IN_PROGRESS");
    const closed = await sessions.complete(opened.id, { completed: 2, failed: 0 });
    assert.equal(closed?.status, "COMPLETED");
    assert.equal(await sessions.complete(opened.id, { completed: 2, failed: 0 }), null);
  });

  it("keeps the newest sessions and drops the oldest", async () => {
    const host = new MemoryHost();
    const sessions = new SyncSessionStore(host.kv, SIGNED_IN);
    const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000);
    const first = await sessions.open("dev-1", 0, at(0));
    let last = first;
    for (let i = 1; i < MAX_SESSIONS + 5; i += 1) last = await sessions.open("dev-1", 0, at(i));
    const held = await sessions.list();
    assert.equal(held.length, MAX_SESSIONS);
    assert.equal(held[0]!.id, last.id, "newest first");
    assert.equal(await sessions.get(first.id), null, "the oldest fell out of the window");
    assert.equal((await host.kv.usage!()).keys, MAX_SESSIONS);
  });

  it("refuses to open a session the store has no room for", async () => {
    const host = new MemoryHost();
    host.kvQuotaBytes = 10;
    await assert.rejects(new SyncSessionStore(host.kv, SIGNED_IN).open("dev-1", 0), SyncStoreFull);
  });
});

// --- Over the routes, as Grout drives them ---------------------------------------------------

const BOUNDARY = "----GroutBoundary";

/**
 * A request carrying the multipart body Grout's `UploadSaveWithQuery` sends (one `saveFile` part,
 * everything else in the query), in the shape Ether v0.3.17+ delivers it: the exact bytes in
 * `bodyBase64` and the client's content type beside them, with no `body` because the bytes are
 * not JSON. `test/save-upload.test.ts` pins the framing byte for byte.
 */
function multipart(fileName: string, bytes: Uint8Array): { bodyBase64: string; contentType: string } {
  const head = utf8Encode(
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="saveFile"; filename="${fileName}"\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = utf8Encode(`\r\n--${BOUNDARY}--\r\n`);
  const out = new Uint8Array(head.length + bytes.length + tail.length);
  out.set(head);
  out.set(bytes, head.length);
  out.set(tail, head.length + bytes.length);
  return { bodyBase64: base64Encode(out), contentType: `multipart/form-data; boundary=${BOUNDARY}` };
}

async function registerDevice(name = "RG35XX"): Promise<string> {
  const response = await dispatch({ method: "POST", path: "/api/devices", body: { name, platform: "muos" } });
  return (bodyOf(response) as { device_id: string }).device_id;
}

describe("a device that built on a version the slot went back from", () => {
  it("is told of the conflict, and its upload is a 409 until it says overwrite", async () => {
    configure({ host: new MemoryHost() });
    const [a, c] = [await registerDevice("A"), await registerDevice("C")];
    const upload = async (device: string, text: string, more = "") =>
      await dispatch({ method: "POST", path: `/api/saves?device_id=${device}${more}`, body: { rom_id: 7, slot: "autosave", file_name: "g.srm", data: Buffer.from(text).toString("base64") } });
    const v1 = bodyOf(await upload(a, "v1"));
    await dispatch({ method: "POST", path: `/api/saves/${v1.id}/downloaded`, body: { device_id: c, content_hash: v1.content_hash } });
    assert.equal((await upload(c, "v2")).status, 200);
    assert.equal((await upload(a, "v1", "&overwrite=true")).status, 200);
    const holding = { rom_id: 7, file_name: "g.srm", slot: "autosave", content_hash: "f".repeat(32), updated_at: "2099-01-01T00:00:00Z", file_size_bytes: 2 };
    const { body } = await negotiateRoute({ device_id: c, saves: [holding] });
    assert.equal(body.operations[0].action, "conflict");
    assert.equal((await upload(c, "v2 and more")).status, 409);
    assert.equal((await upload(c, "v2 and more", "&overwrite=true")).status, 200);
  });
});

describe("two viewers' devices of one id", () => {
  it("have sync sessions of their own", async () => {
    const host = new MemoryHost();
    const [mine, theirs] = [new SyncSessionStore(host.kv, SIGNED_IN), new SyncSessionStore(host.kv, signedInAs("2"))];
    const opened = await mine.open("shared-id", 1);
    assert.equal(await theirs.get(opened.id), null);
    assert.equal(await theirs.complete(opened.id, { completed: 1, failed: 0 }), null);
    assert.deepEqual(await theirs.list("shared-id"), []);
    assert.equal((await mine.get(opened.id))?.status, "IN_PROGRESS");
  });
});

async function negotiateRoute(body: unknown): Promise<{ status: number; body: any }> {
  const response = await dispatch({ method: "POST", path: "/api/sync/negotiate", body: body as Record<string, unknown> });
  return { status: response.status, body: bodyOf(response) };
}

describe("POST /api/sync/negotiate and /complete, as Grout's validation drives them", () => {
  it("plans an unknown save for upload, and completes the session", async () => {
    configure({ host: new MemoryHost() });
    const device = await registerDevice();
    // Exactly the validator's request (`cmd/validation/main.go`): no slot, hash "0", a Go timestamp.
    const negotiated = await negotiateRoute({
      device_id: device,
      saves: [
        { rom_id: 1, file_name: "validator.srm", content_hash: "0", updated_at: "2026-11-20T10:00:00.123456789+13:00", file_size_bytes: 1 },
      ],
    });
    assert.equal(negotiated.status, 200, JSON.stringify(negotiated.body));
    assert.deepEqual(
      negotiated.body.operations.map((op: { action: string; file_name: string }) => [op.action, op.file_name]),
      [["upload", "validator.srm"]],
    );
    assert.equal(negotiated.body.total_upload, 1);
    assert.equal(negotiated.body.total_delete, 0);
    assert.equal(typeof negotiated.body.session_id, "number");

    const completed = await dispatch({
      method: "POST",
      path: `/api/sync/sessions/${negotiated.body.session_id}/complete`,
      body: { operations_completed: 0, operations_failed: 0 },
    });
    assert.equal(completed.status, 200, completed.body);
    const session = (bodyOf(completed) as { session: Record<string, unknown> }).session;
    assert.equal(session.status, "COMPLETED");
    assert.equal(session.device_id, device);
    assert.equal(session.operations_planned, 1);
    assert.equal(typeof session.completed_at, "string");

    const again = await dispatch({
      method: "POST",
      path: `/api/sync/sessions/${negotiated.body.session_id}/complete`,
      body: { operations_completed: 0, operations_failed: 0 },
    });
    const listed = bodyOf(await dispatch({ method: "GET", path: "/api/sync/sessions" })) as Array<{ user_id: number }>;
    assert.deepEqual(listed.map((entry) => entry.user_id), [Number(VIEWER)], "the viewer's, not its place in the list");
    assert.equal(again.status, 400);
    assert.equal(bodyOf(again).detail, "Session is already COMPLETED");
  });

  it("answers RomM's errors for a missing device id, an unknown device, a bad save, and an unknown session", async () => {
    configure({ host: new MemoryHost() });
    assert.equal((await negotiateRoute({ saves: [] })).status, 400);
    assert.equal((await negotiateRoute({ device_id: "ghost", saves: [] })).status, 404);
    const device = await registerDevice();
    const bad = await negotiateRoute({ device_id: device, saves: [{ rom_id: 1, file_name: "a.srm", file_size_bytes: 1 }] });
    assert.equal(bad.status, 422);
    assert.match(bad.body.detail, /saves\[0\]\.updated_at/);
    const unknown = await dispatch({ method: "POST", path: "/api/sync/sessions/999/complete", body: {} });
    assert.equal(unknown.status, 404);
  });

  it("refuses a device with sync turned off", async () => {
    const host = new MemoryHost();
    configure({ host });
    const device = await registerDevice();
    const raw = JSON.parse((await host.kv.get(`device:v3:${VIEWER}:${device}`))!);
    await host.kv.put(`device:v3:${VIEWER}:${device}`, JSON.stringify({ ...raw, syncEnabled: false }));
    const refused = await negotiateRoute({ device_id: device, saves: [] });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.detail, "Sync is disabled for this device");
  });

  it("lists and reads sessions", async () => {
    configure({ host: new MemoryHost() });
    const device = await registerDevice();
    const { body } = await negotiateRoute({ device_id: device, saves: [] });
    const list = bodyOf(await dispatch({ method: "GET", path: `/api/sync/sessions?device_id=${device}` })) as unknown[];
    assert.equal(list.length, 1);
    const one = await dispatch({ method: "GET", path: `/api/sync/sessions/${body.session_id}` });
    assert.equal(one.status, 200);
  });
});

describe("a full sync cycle", () => {
  const SAVE = utf8Encode("battery save, version one");
  const EDITED = utf8Encode("battery save, version two");

  it("uploads once, then agrees, then uploads only the edit", async () => {
    const host = new MemoryHost();
    configure({ host });
    const device = await registerDevice();
    const local = (bytes: Uint8Array, at: string) => ({
      rom_id: 7,
      file_name: "game.srm",
      slot: "autosave",
      emulator: "snes9x",
      content_hash: md5(bytes),
      updated_at: at,
      file_size_bytes: bytes.length,
    });

    // 1. A save the server has never seen.
    const first = await negotiateRoute({ device_id: device, saves: [local(SAVE, "2026-11-20T10:00:00Z")] });
    assert.equal(first.body.operations[0].action, "upload");

    // 2. Grout uploads it the way it does: multipart body, slot/emulator/device_id in the query.
    const uploaded = await dispatch({
      method: "POST",
      path: `/api/saves?rom_id=7&device_id=${device}&emulator=snes9x&slot=autosave&autocleanup=true&autocleanup_limit=10`,
      ...multipart("game.srm", SAVE),
      headers: {},
    });
    assert.equal(uploaded.status, 200, uploaded.body);
    const saved = bodyOf(uploaded);
    assert.equal(saved.slot, "autosave", "the query slot is honoured");
    assert.equal(saved.emulator, "snes9x");
    assert.equal(saved.content_hash, md5(SAVE), "the server's hash is the client's MD5");
    assert.equal(saved.device_syncs[0]?.device_id, device, "the upload recorded the device's baseline");

    // 3. The same file, unchanged: nothing to do — not a download of the copy just uploaded.
    const second = await negotiateRoute({ device_id: device, saves: [local(SAVE, "2026-11-20T10:00:00Z")] });
    assert.deepEqual(
      second.body.operations.map((op: { action: string }) => op.action),
      ["no_op"],
    );

    // 4. The player saves again on the device: an upload, paired with the server save by slot.
    const third = await negotiateRoute({ device_id: device, saves: [local(EDITED, "2099-01-01T00:00:00Z")] });
    assert.equal(third.body.operations[0].action, "upload");
    assert.equal(third.body.operations[0].save_id, saved.id);
  });

  it("pairs a save sent under an id the game had, and answers under that id (ADR-0112)", async () => {
    const host = new MemoryHost();
    configure({ host });
    const device = await registerDevice();
    await dispatch({
      method: "POST",
      path: `/api/saves?rom_id=7&device_id=${device}&emulator=snes9x&slot=autosave`,
      ...multipart("game.srm", SAVE),
      headers: {},
    });
    await keepFormerIds(host.kv, "next", [[7, 70]]);
    for (const id of [7, 70]) {
      const { body } = await negotiateRoute({
        device_id: device,
        rom_ids: [id],
        saves: [{ rom_id: id, file_name: "game.srm", slot: "autosave", content_hash: md5(SAVE), updated_at: "2099-01-01T00:00:00Z", file_size_bytes: SAVE.length }],
      });
      assert.deepEqual(body.operations.map((op: { action: string; rom_id: number }) => [op.action, op.rom_id]), [["no_op", id]]);
      const listed = bodyOf(await dispatch({ method: "GET", path: `/api/saves?rom_ids=${id}` })) as unknown[];
      assert.equal(listed.length, 1);
    }
  });

  it("keeps two handhelds of one model apart: one's progress is offered to the other, never overwritten by it", async () => {
    configure({ host: new MemoryHost() });
    const a = await registerDevice("Retroid Pocket 5");
    const b = await registerDevice("Retroid Pocket 5");
    const put = (device: string, bytes: Uint8Array) =>
      dispatch({ method: "POST", path: `/api/saves?rom_id=7&device_id=${device}&slot=autosave`, ...multipart("game.srm", bytes), headers: {} });
    const first = bodyOf(await put(a, SAVE)) as { id: number };
    await dispatch({ method: "POST", path: `/api/saves/${first.id}/downloaded`, body: { device_id: b } });
    await put(a, EDITED);
    const { body } = await negotiateRoute({
      device_id: b,
      saves: [{ rom_id: 7, file_name: "game.srm", slot: "autosave", content_hash: md5(SAVE), updated_at: "2099-01-01T00:00:00Z", file_size_bytes: SAVE.length }],
    });
    assert.deepEqual(body.operations.map((op: { action: string }) => op.action), ["download"]);
    assert.equal((await put(b, utf8Encode("b's own progress"))).status, 409);
  });

  it("calls a device current when it holds the save's version, whichever device asks, and lists the asker first", async () => {
    configure({ host: new MemoryHost() });
    const [p, q, r] = [await registerDevice("P"), await registerDevice("Q"), await registerDevice("R")];
    const put = async (device: string, bytes: Uint8Array) =>
      bodyOf(await dispatch({ method: "POST", path: `/api/saves?rom_id=7&device_id=${device}&slot=autosave&overwrite=true`, ...multipart("game.srm", bytes), headers: {} })) as { id: number };
    const v1 = await put(q!, SAVE);
    await put(p!, EDITED);
    await put(p!, SAVE); // The first version again: it is the newest now, and Q synced it before that.
    const syncs = async (device: string) =>
      (bodyOf(await dispatch({ method: "GET", path: `/api/saves/${v1.id}?device_id=${device}` })) as { device_syncs: Array<{ device_id: string; is_current: boolean; is_untracked: boolean }> }).device_syncs;
    assert.deepEqual((await syncs(q!)).map((sync) => [sync.device_id, sync.is_current]), [[q, false], [p, true]]);
    // One that never synced it is listed as not current (RomM's `_build_save_schema`).
    assert.deepEqual((await syncs(r!))[0], { device_id: r, device_name: "R", last_synced_at: (await syncs(r!))[0]!["last_synced_at" as never], is_untracked: false, is_current: false });
  });

  it("answers every game Grout asks for with a repeated rom_ids, and each slot's latest save", async () => {
    configure({ host: new MemoryHost() });
    for (const id of [7, 8, 9]) await dispatch({ method: "POST", path: `/api/saves?rom_id=${id}&slot=autosave`, ...multipart("game.srm", SAVE), headers: {} });
    for (const request of [{ path: "/api/saves", query: { rom_ids: ["7", "9"] } }, { path: "/api/saves?rom_ids=7&rom_ids=9" }, { path: "/api/saves?rom_ids=7,9" }]) {
      const listed = bodyOf(await dispatch({ method: "GET", ...request })) as Array<{ rom_id: number }>;
      assert.deepEqual(listed.map((save) => save.rom_id).sort(), [7, 9]);
    }
    const summary = bodyOf(await dispatch({ method: "GET", path: "/api/saves/summary?rom_id=7" })) as { total_count: number; slots: Array<{ slot: string; count: number; latest: { file_name: string; updated_at: string } }> };
    assert.equal(summary.total_count, 1);
    assert.match(summary.slots[0]!.latest.file_name, /^game \[.*\]\.srm$/);
    assert.ok(Number.isFinite(Date.parse(summary.slots[0]!.latest.updated_at)));
  });

  it("offers a second device the save, and agrees once it has downloaded it", async () => {
    configure({ host: new MemoryHost() });
    const first = await registerDevice("RG35XX");
    const second = await registerDevice("Miyoo");
    await dispatch({
      method: "POST",
      path: `/api/saves?rom_id=7&device_id=${first}&emulator=snes9x&slot=autosave`,
      ...multipart("game.srm", SAVE),
      headers: {},
    });

    const offered = await negotiateRoute({ device_id: second, saves: [] });
    assert.equal(offered.body.operations[0].action, "download");
    assert.equal(offered.body.operations[0].server_content_hash, md5(SAVE));
    const saveId = offered.body.operations[0].save_id as number;

    const confirmed = await dispatch({ method: "POST", path: `/api/saves/${saveId}/downloaded`, body: { device_id: second } });
    assert.equal(confirmed.status, 200);
    // The save itself, as RomM answers: Argosy decodes the reply as one.
    assert.equal((confirmed.body as unknown as { id: number }).id, saveId);
    const after = await negotiateRoute({
      device_id: second,
      saves: [{ rom_id: 7, file_name: "game.srm", slot: "autosave", content_hash: md5(SAVE), updated_at: "2099-01-01T00:00:00Z", file_size_bytes: SAVE.length }],
    });
    assert.deepEqual(
      after.body.operations.map((op: { action: string }) => op.action),
      ["no_op"],
    );
  });

  it("forgets a deleted save's marks, so they do not outlive it", async () => {
    const host = new MemoryHost();
    configure({ host });
    const device = await registerDevice();
    const uploaded = bodyOf(
      await dispatch({ method: "POST", path: `/api/saves?rom_id=7&device_id=${device}&slot=autosave`, ...multipart("a.srm", SAVE), headers: {} }),
    );
    assert.equal((await dispatch({ method: "DELETE", path: `/api/saves/${uploaded.id}` })).status, 200);
    assert.deepEqual(await new DeviceStore(host.kv, SIGNED_IN).syncedBy(uploaded.id), []);
    assert.equal((await saveStore(host, SIGNED_IN).list()).length, 0);
  });
});
