// Saves, states, sync marks and collections belong to the Viewer whose request stored them (ADR-0085).
//
// Two people signed in to one install are two viewers (`X-Ether-Viewer`, Ether's proxy). Each sees
// only their own: another viewer's id answers RomM's not-found, as a device does, and a request with
// no viewer is refused. Durable bytes two viewers both hold are stored once, and stay until the last
// record naming them goes.

import { swept } from "./swept.ts";
import { adapterRequest } from "../src/testing/ether-proxy.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { configure, dispatch } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { base64Encode, utf8Encode } from "../src/sources/bytes.ts";
import { bodyOf } from "./body.ts";

const ALICE = 7;
const BOB = 9;
const GAME = FIXTURE_GAMES[0]!;
const SRM = utf8Encode("battery save bytes");

function setup(): MemoryHost {
  const host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  return host;
}

async function as(viewer: number | null, method: string, path: string, extra: { body?: unknown; bodyBase64?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(extra.headers ?? {}) };
  if (extra.body !== undefined) headers["Content-Type"] = "application/json";
  if (viewer !== null) headers["X-Ether-Viewer"] = String(viewer);
  return dispatch({
    method,
    ...adapterRequest(path),
    headers,
    ...(extra.body === undefined ? {} : { body: JSON.stringify(extra.body) }),
    ...(extra.bodyBase64 === undefined ? {} : { bodyBase64: extra.bodyBase64 }),
  });
}

async function uploadSave(viewer: number, fileName: string, bytes: Uint8Array = SRM, romId = GAME.id): Promise<{ id: number; user_id: number }> {
  const response = await as(viewer, "POST", "/api/saves", { body: { rom_id: romId, file_name: fileName, data: base64Encode(bytes) } });
  assert.equal(response.status, 200, JSON.stringify(bodyOf(response)));
  return bodyOf(response) as { id: number; user_id: number };
}

describe("saves are the viewer's own", () => {
  it("another viewer neither lists, reads, downloads, overwrites nor deletes them", async () => {
    setup();
    const save = await uploadSave(ALICE, "game.srm");

    assert.deepEqual(bodyOf(await as(BOB, "GET", "/api/saves")), []);
    assert.deepEqual(bodyOf(await as(BOB, "GET", `/api/saves?rom_id=${GAME.id}`)), []);
    assert.equal((await as(BOB, "GET", `/api/saves/${save.id}`)).status, 404);
    assert.equal((await as(BOB, "GET", `/api/saves/${save.id}/content`)).status, 404);
    assert.equal((await as(BOB, "PUT", `/api/saves/${save.id}`, { body: { data: base64Encode(utf8Encode("bob's")) } })).status, 404);
    assert.equal((await as(BOB, "DELETE", `/api/saves/${save.id}`)).status, 404);
    assert.deepEqual(bodyOf(await as(BOB, "POST", "/api/saves/delete", { body: { saves: [save.id] } })), []);
    assert.equal((bodyOf(await as(BOB, "GET", `/api/saves/summary?rom_id=${GAME.id}`)) as { total_count: number }).total_count, 0);

    // Bob's own save of the same name is a second save, and Alice's is unchanged.
    const bobs = await uploadSave(BOB, "game.srm", utf8Encode("bob's own"));
    assert.notEqual(bobs.id, save.id);
    const alices = bodyOf(await as(ALICE, "GET", "/api/saves")) as Array<{ id: number; file_size_bytes: number }>;
    assert.deepEqual(alices.map((entry) => [entry.id, entry.file_size_bytes]), [[save.id, SRM.length]]);
  });

  it("each viewer's saves name that viewer's RomM user, the id /api/users/me answers", async () => {
    setup();
    const alices = await uploadSave(ALICE, "a.srm");
    const bobs = await uploadSave(BOB, "b.srm");
    const aliceMe = bodyOf(await as(ALICE, "GET", "/api/users/me")) as { id: number };
    const bobMe = bodyOf(await as(BOB, "GET", "/api/users/me")) as { id: number };
    assert.equal(aliceMe.id, ALICE);
    assert.equal(bobMe.id, BOB);
    assert.equal(alices.user_id, ALICE);
    assert.equal(bobs.user_id, BOB);
  });

  it("a request with no viewer is refused", async () => {
    setup();
    assert.equal((await as(null, "GET", "/api/saves")).status, 401);
    assert.equal((await as(null, "POST", "/api/saves", { body: { rom_id: GAME.id, file_name: "x.srm", data: base64Encode(SRM) } })).status, 401);
    assert.equal((await as(null, "GET", "/api/states")).status, 401);
    assert.equal((await as(null, "GET", "/api/collections")).status, 401);
    assert.equal((await as(null, "POST", "/api/sync/negotiate", { body: { device_id: "x", saves: [] } })).status, 401);
  });
});

describe("durable bytes two viewers both hold", () => {
  it("are stored once, and stay until the last save naming them is deleted", async () => {
    const host = setup();
    const alices = await uploadSave(ALICE, "game.srm");
    const bobs = await uploadSave(BOB, "game.srm");
    const aliceRef = (await as(ALICE, "GET", `/api/saves/${alices.id}/content`)).blob?.ref;
    const bobRef = (await as(BOB, "GET", `/api/saves/${bobs.id}/content`)).blob?.ref;
    assert.ok(aliceRef);
    assert.equal(bobRef, aliceRef, "identical bytes share one durable blob");

    assert.equal((await as(ALICE, "DELETE", `/api/saves/${alices.id}`)).status, 200);
    await swept(host);
    assert.deepEqual(new Uint8Array(await host.cache.open(bobRef!)), SRM, "Bob's save keeps the bytes Alice's delete would have freed");

    assert.equal((await as(BOB, "DELETE", `/api/saves/${bobs.id}`)).status, 200);
    await swept(host);
    await assert.rejects(async () => host.cache.open(bobRef!), Error, "the last delete frees them");
  });

  it("a save replaced by one viewer leaves the bytes another viewer's state still names", async () => {
    const host = setup();
    const save = await uploadSave(ALICE, "game.srm");
    const state = await as(BOB, "POST", `/api/states?rom_id=${GAME.id}&emulator=snes9x`, stateForm("game.state", SRM));
    assert.equal(state.status, 200, JSON.stringify(bodyOf(state)));
    const ref = (await as(ALICE, "GET", `/api/saves/${save.id}/content`)).blob!.ref;

    await uploadSave(ALICE, "game.srm", utf8Encode("a new version"));
    const stateId = (bodyOf(state) as { id: number }).id;
    assert.equal((await as(BOB, "GET", `/api/states/${stateId}/content`)).blob?.ref, ref);
    await swept(host);
    assert.deepEqual(new Uint8Array(await host.cache.open(ref)), SRM);
  });
});

describe("states are the viewer's own", () => {
  it("another viewer neither lists, reads, downloads, replaces nor deletes them", async () => {
    setup();
    const uploaded = await as(ALICE, "POST", `/api/states?rom_id=${GAME.id}&emulator=snes9x`, stateForm("game.state", SRM));
    assert.equal(uploaded.status, 200);
    const state = bodyOf(uploaded) as { id: number; user_id: number };
    assert.equal(state.user_id, ALICE);

    assert.deepEqual(bodyOf(await as(BOB, "GET", `/api/states?rom_id=${GAME.id}`)), []);
    assert.deepEqual(bodyOf(await as(BOB, "GET", "/api/states/identifiers")), []);
    assert.equal((await as(BOB, "GET", `/api/states/${state.id}`)).status, 404);
    assert.equal((await as(BOB, "GET", `/api/states/${state.id}/content`)).status, 404);
    assert.equal((await as(BOB, "PUT", `/api/states/${state.id}`, stateForm("game.state", utf8Encode("bob's")))).status, 404);
    // RomM's bulk delete names the first id it does not hold, and removes nothing.
    assert.equal((await as(BOB, "POST", "/api/states/delete", { body: { states: [state.id] } })).status, 404);

    // Bob's upload of the same name is his own state, and Alice's is untouched.
    const bobs = bodyOf(await as(BOB, "POST", `/api/states?rom_id=${GAME.id}&emulator=snes9x`, stateForm("game.state", utf8Encode("bob's")))) as { id: number };
    assert.notEqual(bobs.id, state.id);
    const alices = bodyOf(await as(ALICE, "GET", `/api/states?rom_id=${GAME.id}`)) as Array<{ id: number; file_size_bytes: number }>;
    assert.deepEqual(alices.map((entry) => [entry.id, entry.file_size_bytes]), [[state.id, SRM.length]]);
  });
});

describe("sync is negotiated against the viewer's own saves and marks", () => {
  it("another viewer's save of the same game and name is not on the server for this viewer", async () => {
    setup();
    const alicesDevice = await registerDevice(ALICE, "Alice's RG35XX");
    const uploaded = await as(ALICE, "POST", `/api/saves?device_id=${alicesDevice}`, { body: { rom_id: GAME.id, file_name: "game.srm", data: base64Encode(SRM) } });
    assert.equal(uploaded.status, 200);
    const saveId = (bodyOf(uploaded) as { id: number }).id;

    const bobsDevice = await registerDevice(BOB, "Bob's RG35XX");
    const negotiated = await as(BOB, "POST", "/api/sync/negotiate", {
      body: { device_id: bobsDevice, saves: [{ rom_id: GAME.id, file_name: "game.srm", content_hash: "0", updated_at: "2026-12-01T10:00:00Z", file_size_bytes: 3 }] },
    });
    assert.equal(negotiated.status, 200, JSON.stringify(bodyOf(negotiated)));
    const plan = bodyOf(negotiated) as { operations: Array<{ action: string }> };
    assert.deepEqual(plan.operations.map((op) => op.action), ["upload"], "Bob's copy goes up as his own, not down from Alice's");

    // Alice's device marks are hers, and Bob cannot mark her save.
    const alices = bodyOf(await as(ALICE, "GET", `/api/saves/${saveId}`)) as { device_syncs: Array<{ device_id: string }> };
    assert.deepEqual(alices.device_syncs.map((sync) => sync.device_id), [alicesDevice]);
    assert.equal((await as(BOB, "POST", `/api/saves/${saveId}/downloaded`, { body: { device_id: bobsDevice } })).status, 404);
  });
});

describe("collections are the viewer's own", () => {
  it("another viewer neither lists, reads, changes nor deletes them, and each has their own favourites", async () => {
    setup();
    const created = await as(ALICE, "POST", "/api/collections?is_favorite=true", { body: { name: "Favorites" } });
    assert.equal(created.status, 200, JSON.stringify(bodyOf(created)));
    const favourites = bodyOf(created) as { id: number; user_id: number };
    assert.equal(favourites.user_id, ALICE);

    assert.deepEqual(bodyOf(await as(BOB, "GET", "/api/collections")), []);
    assert.deepEqual(bodyOf(await as(BOB, "GET", "/api/collections/identifiers")), []);
    assert.equal((await as(BOB, "GET", `/api/collections/${favourites.id}`)).status, 404);
    assert.equal((await as(BOB, "PUT", `/api/collections/${favourites.id}`, { body: { rom_ids: "[1]" } })).status, 404);
    assert.equal((await as(BOB, "DELETE", `/api/collections/${favourites.id}`)).status, 404);

    // Bob's favourites are a second collection, not Alice's found again.
    const bobs = bodyOf(await as(BOB, "POST", "/api/collections?is_favorite=true", { body: { name: "Favorites" } })) as { id: number; user_id: number };
    assert.notEqual(bobs.id, favourites.id);
    assert.equal(bobs.user_id, BOB);
    assert.deepEqual((bodyOf(await as(ALICE, "GET", "/api/collections")) as Array<{ id: number }>).map((entry) => entry.id), [favourites.id]);
  });
});

async function registerDevice(viewer: number, name: string): Promise<string> {
  const response = await as(viewer, "POST", "/api/devices", { body: { name, platform: "muos" } });
  return (bodyOf(response) as { device_id: string }).device_id;
}

/** Argosy's state upload: one `stateFile` part, as OkHttp frames it. */
function stateForm(fileName: string, bytes: Uint8Array): { bodyBase64: string; headers: Record<string, string> } {
  const boundary = "9c1d6e2a-4b3f-4e8d-a7c5-1f0b2e3d4c5a";
  const head = utf8Encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="stateFile"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = utf8Encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + bytes.length + tail.length);
  body.set(head);
  body.set(bytes, head.length);
  body.set(tail, head.length + bytes.length);
  return { bodyBase64: base64Encode(body), headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` } };
}
