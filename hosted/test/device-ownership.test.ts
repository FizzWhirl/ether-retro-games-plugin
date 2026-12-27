// Devices belong to the Viewer who signed them in (#21 story 11, #24's review): a paired device's id
// is its own and unguessable, its owner is the request's signed-in viewer and never anything the
// client says, and no viewer reads, changes or syncs through another's device.
//
// Requests are dispatched as Ether relays them: a pairing request under `/.pairing` with no viewer
// and one pairing call, every other request with the `X-Ether-Viewer` Ether resolved from the token.

import { adapterRequest } from "../src/testing/ether-proxy.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { configure, dispatch } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { pairingOnly } from "../src/testing/pairing.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { describeDevice } from "../src/intake/pairing.ts";
import { bodyOf } from "./body.ts";

const catalogue = new InMemoryCatalogue(FIXTURE_GAMES);

async function pairing(host: MemoryHost, subpath: string, body: unknown) {
  configure({ host: pairingOnly(host), catalogue });
  try {
    return await dispatch({
      method: "POST",
      path: `/ether/v1/frontend/romm/.pairing${subpath}`,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } finally {
    configure({ host, catalogue });
  }
}

async function signedIn(method: string, path: string, viewer: number | null, body?: unknown) {
  const headers: Record<string, string> = body === undefined ? {} : { "Content-Type": "application/json" };
  if (viewer !== null) headers["X-Ether-Viewer"] = String(viewer);
  return dispatch({
    method,
    ...adapterRequest(path),
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function pairDevice(host: MemoryHost, device: Record<string, unknown>, viewer: number): Promise<string> {
  const started = bodyOf(await pairing(host, "/api/auth/device/init", device)) as Record<string, any>;
  host.pairing.approve(started.user_code, viewer);
  const token = bodyOf(await pairing(host, "/api/auth/device/token", { device_code: started.device_code })) as Record<string, any>;
  return token.device_id as string;
}

const ARGOSY = { client_device_identifier: "argosy-abc", name: "Retroid Pocket 5", client: "argosy", client_version: "3.6.0" };

function setup(): MemoryHost {
  const host = new MemoryHost();
  configure({ host, catalogue });
  return host;
}

async function register(viewer: number | null, body: Record<string, unknown>): Promise<{ status: number; id: string }> {
  const answered = await signedIn("POST", "/api/devices", viewer, body);
  return { status: answered.status, id: (bodyOf(answered) as { device_id?: string }).device_id ?? "" };
}

test("two identical devices paired by different viewers get different ids, and neither id follows from the description", async () => {
  const host = setup();
  const first = await pairDevice(host, ARGOSY, 7);
  const second = await pairDevice(host, ARGOSY, 9);
  assert.notEqual(first, second);
  // What another viewer could compute from the device's name, platform, client and version alone.
  const guessed = `paired-${describeDevice({ name: ARGOSY.name, platform: "", client: ARGOSY.client, version: ARGOSY.client_version })}`;
  assert.notEqual(first, guessed);
  assert.notEqual(second, guessed);
  // Pairing the same device again by the same viewer is a new pairing too.
  assert.notEqual(await pairDevice(host, ARGOSY, 7), first);
});

test("a device paired by one viewer is that viewer's, and another viewer naming its id does not reach it", async () => {
  // Another viewer naming the id was answered 404, where an id nobody holds is adopted: the answer
  // told them someone held it. Each viewer's ids are their own, so they get a device of their own
  // under that id, and the pairing viewer's is untouched.
  const host = setup();
  const id = await pairDevice(host, ARGOSY, 7);
  const path = `/api/devices/${encodeURIComponent(id)}`;
  assert.equal((await signedIn("PUT", path, 7, { name: "Seven's" })).status, 200);
  const nine = await signedIn("GET", path, 9);
  assert.equal(nine.status, 200);
  assert.notEqual((bodyOf(nine) as { name: string }).name, "Seven's");
  assert.equal((await signedIn("DELETE", path, 9)).status, 200);
  const seven = await signedIn("GET", path, 7);
  assert.equal((bodyOf(seven) as { name: string }).name, "Seven's");
  assert.deepEqual(bodyOf(await signedIn("GET", "/api/devices", 9)), []);
});

test("the owner is the signed-in viewer, never a viewer the body names", async () => {
  setup();
  const made = await register(9, { name: "RG35XX", platform: "muos", viewer: "7" });
  assert.equal(made.status, 200);
  assert.equal((await signedIn("GET", `/api/devices/${made.id}`, 9)).status, 200);
  assert.equal((await signedIn("GET", `/api/devices/${made.id}`, 7)).status, 404);
});

test("a PUT from another viewer neither takes over nor changes a device, and is answered as for an unknown id", async () => {
  // It was a 404 where an unknown id is restored (200), which told the viewer that someone held it.
  // Each viewer's ids are their own, so the PUT restores a device of the asking viewer's own.
  setup();
  const mine = await register(7, { name: "RG35XX", platform: "muos" });
  const taken = await signedIn("PUT", `/api/devices/${mine.id}`, 9, { viewer: "9", name: "Stolen" });
  const unknown = await signedIn("PUT", "/api/devices/dev-nobody", 9, { name: "Stolen" });
  assert.equal(taken.status, unknown.status);
  const still = await signedIn("GET", `/api/devices/${mine.id}`, 7);
  assert.equal(still.status, 200);
  assert.equal((bodyOf(still) as { name: string }).name, "RG35XX");
});

test("a device registered with no viewer in its body belongs to the signed-in viewer", async () => {
  const host = setup();
  await pairing(host, "/api/client-tokens/exchange", { code: host.pairing.makeCode(3) });
  const made = await register(3, { name: "Retroid Pocket 5", client_version: "3.6.0" });
  assert.equal((await signedIn("GET", `/api/devices/${made.id}`, 3)).status, 200);
  assert.equal((await signedIn("GET", `/api/devices/${made.id}`, 4)).status, 404);
});

test("a request with no signed-in viewer registers nothing", async () => {
  setup();
  const made = await register(null, { name: "RG35XX", platform: "muos" });
  assert.notEqual(made.status, 200);
});

test("another viewer cannot read, update, delete, list or sync through a device", async () => {
  setup();
  const mine = await register(7, { name: "RG35XX", platform: "muos" });
  const path = `/api/devices/${mine.id}`;
  assert.equal((await signedIn("DELETE", path, 9)).status, 404);
  assert.equal((await signedIn("GET", path, 7)).status, 200, "a refused delete removes nothing");
  assert.equal((await signedIn("POST", `${path}/installs/claim`, 9)).status, 404);

  const listed = bodyOf(await signedIn("GET", "/api/devices", 9)) as Array<{ id: string }>;
  assert.deepEqual(listed, []);
  assert.deepEqual((bodyOf(await signedIn("GET", "/api/devices", 7)) as Array<{ id: string }>).map((d) => d.id), [mine.id]);

  assert.equal((await signedIn("POST", "/api/sync/negotiate", 7, { device_id: mine.id, saves: [] })).status, 200);
  const state = await signedIn("PUT", `/api/states/1?device_id=${mine.id}`, 9, {});
  assert.equal(state.status, 404);
  assert.deepEqual(bodyOf(await signedIn("GET", "/api/devices", 9)), []);
  assert.equal((await signedIn("POST", "/api/activity/heartbeat", 9, { device_id: mine.id, rom_id: 1 })).status, 404);

  assert.equal((await signedIn("DELETE", path, 7)).status, 200);
});

// It was a 404 here too. Grout never registers again once it has an id, so an id of the plugin's own making
// that this viewer does not hold is given back to them (`DeviceStore.active`), whoever else holds it.
test("a sync that names another viewer's device id gets a device of its own, and touches nothing of theirs", async () => {
  setup();
  const theirs = await register(7, { name: "RG35XX", platform: "muos" });
  const before = bodyOf(await signedIn("GET", `/api/devices/${theirs.id}`, 7));
  assert.equal((await signedIn("POST", "/api/sync/negotiate", 9, { device_id: theirs.id, saves: [] })).status, 200);
  assert.equal((await signedIn("POST", `/api/saves?device_id=${theirs.id}`, 9, { rom_id: 1, file_name: "a.srm", data: "AAAA" })).status, 200);
  const own = bodyOf(await signedIn("GET", `/api/devices/${theirs.id}`, 9)) as { name: string };
  assert.notEqual(own.name, "RG35XX", "nothing of the other's is shown");
  const after = bodyOf(await signedIn("GET", `/api/devices/${theirs.id}`, 7)) as { last_seen: string };
  assert.deepEqual({ ...after, last_seen: "" }, { ...(before as object), last_seen: "" });
  assert.deepEqual(bodyOf(await signedIn("GET", "/api/saves", 7)), []);
  assert.equal((await signedIn("POST", "/api/sync/negotiate", 9, { device_id: "dev-made-up", saves: [] })).status, 404, "an id the plugin never gave out");
});

test("another viewer cannot see or complete a sync session opened by a device", async () => {
  setup();
  const mine = await register(7, { name: "RG35XX", platform: "muos" });
  const opened = bodyOf(await signedIn("POST", "/api/sync/negotiate", 7, { device_id: mine.id, saves: [] })) as { session_id: number };
  assert.equal((await signedIn("GET", `/api/sync/sessions/${opened.session_id}`, 9)).status, 404);
  assert.deepEqual(bodyOf(await signedIn("GET", "/api/sync/sessions", 9)), []);
  assert.deepEqual(bodyOf(await signedIn("GET", `/api/sync/sessions?device_id=${mine.id}`, 9)), []);
  assert.equal((await signedIn("POST", `/api/sync/sessions/${opened.session_id}/complete`, 9, {})).status, 404);
  assert.equal((await signedIn("GET", `/api/sync/sessions/${opened.session_id}`, 7)).status, 200);
  assert.equal((bodyOf(await signedIn("GET", "/api/sync/sessions", 7)) as unknown[]).length, 1);
});

test("a viewer registering a device with another viewer's name and platform, or its id, gets a device of their own", async () => {
  setup();
  const theirs = await register(7, { name: "RG35XX", platform: "muos" });
  const byName = await register(9, { name: "RG35XX", platform: "muos" });
  assert.notEqual(byName.id, theirs.id);
  assert.equal((await signedIn("GET", `/api/devices/${theirs.id}`, 9)).status, 404);
  // A requested id is kept whether or not another viewer holds it: a different id back would say
  // that someone does. The two devices stay apart.
  const byId = await register(9, { id: theirs.id, name: "Mine", platform: "muos" });
  const unheld = await register(9, { id: "dev-nobody", name: "Other", platform: "muos" });
  assert.equal(byId.id, theirs.id);
  assert.equal(unheld.id, "dev-nobody");
  const seven = await signedIn("GET", `/api/devices/${theirs.id}`, 7);
  assert.equal((bodyOf(seven) as { name: string }).name, "RG35XX");
  assert.equal((bodyOf(await signedIn("GET", `/api/devices/${theirs.id}`, 9)) as { name: string }).name, "Mine");
  assert.equal((bodyOf(await signedIn("GET", "/api/devices", 7)) as unknown[]).length, 1);
  assert.equal((await signedIn("DELETE", `/api/devices/${theirs.id}`, 9)).status, 200);
  assert.equal((await signedIn("GET", `/api/devices/${theirs.id}`, 7)).status, 200, "deleting one's own leaves the other's");
});
