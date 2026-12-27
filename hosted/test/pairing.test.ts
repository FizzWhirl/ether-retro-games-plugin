// Signing a client in through Ether's pairing (v0.4.0, ether#1371): Grout's and Argosy's device flow
// carried by Quick Connect, and the pairing code exchanged with `frontend.exchangeCode`.
//
// A pairing request is dispatched the way Ether relays it: under `/.pairing`, with no viewer, on a
// host that refuses everything but one pairing call (`pairingOnly`). Every other request carries the
// token as Ether's proxy resolves it: `X-Ether-Viewer`.

import { signedInAs } from "./signed-in.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { configure, dispatch } from "../src/plugin.ts";
import { DeviceStore } from "../src/intake/devices.ts";
import { PAIRING_CODE_LENGTH, PAIRING_PATHS, PUBLIC_PATHS } from "../src/romm/pairing.ts";
import { pairedDeviceId, readPairedId } from "../src/intake/pairing.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { pairingOnly, publicOnly } from "../src/testing/pairing.ts";
import { adapterRequest, throughEther } from "../src/testing/ether-proxy.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { bodyOf } from "./body.ts";

const catalogue = new InMemoryCatalogue(FIXTURE_GAMES);

/** A POST Ether relays to a pairing path: no credential, so no viewer, and one host call. */
async function pairing(host: MemoryHost, subpath: string, body: unknown) {
  configure({ host: pairingOnly(host), catalogue });
  try {
    return await dispatch({
      method: "POST",
      path: `/ether/v1/frontend/romm/.pairing${subpath}`,
      headers: { "Content-Type": "application/json", "User-Agent": "Go-http-client/1.1" },
      body: JSON.stringify(body),
    });
  } finally {
    configure({ host, catalogue });
  }
}

const GROUT = {
  client_device_identifier: "c0ffee",
  name: "Miyoo Flip",
  client: "grout",
  platform: "spruce",
  client_version: "5.4.1.0",
  requested_scopes: ["roms.read"],
};

test("Grout's device flow opens a Quick Connect request and hands over Ether's token once a person approves", async () => {
  const host = new MemoryHost();
  const init = await pairing(host, "/api/auth/device/init", GROUT);
  assert.equal(init.status, 200);
  const started = bodyOf(init) as Record<string, any>;
  assert.deepEqual(host.pairing.initiated, [{ deviceId: "c0ffee", deviceName: "Miyoo Flip", client: "grout", version: "5.4.1.0" }]);
  assert.match(started.user_code, /^[A-Z2-9]{6}$/);
  assert.ok(started.expires_in > 0 && started.expires_in <= 600);

  const pending = await pairing(host, "/api/auth/device/token", { device_code: started.device_code });
  assert.equal(pending.status, 400);
  assert.equal((bodyOf(pending) as { detail: string }).detail, "authorization_pending");

  host.pairing.approve(started.user_code, 7);
  const approved = await pairing(host, "/api/auth/device/token", { device_code: started.device_code });
  assert.equal(approved.status, 200);
  const token = bodyOf(approved) as Record<string, any>;
  assert.equal(host.pairing.tokens.get(token.access_token), 7, "the token is the one Ether minted for the approver");
  assert.ok(token.device_id);
  assert.equal(typeof token.id, "number");
  assert.notEqual(token.id, 0, "Argosy's model declares the id non-null");
});

/** A request carrying the token, as Ether's proxy passes it on: the viewer it resolved. */
async function signedIn(method: string, path: string, viewer: number, body?: unknown, query?: Record<string, string>) {
  return dispatch({
    method,
    ...adapterRequest(path),
    headers: { "X-Ether-Viewer": String(viewer), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(query === undefined ? {} : { query }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** Pair a device through the whole device flow, approved by `viewer`; the token reply. */
async function pairDevice(host: MemoryHost, device: Record<string, unknown>, viewer: number) {
  const started = bodyOf(await pairing(host, "/api/auth/device/init", device)) as Record<string, any>;
  host.pairing.approve(started.user_code, viewer);
  return bodyOf(await pairing(host, "/api/auth/device/token", { device_code: started.device_code })) as Record<string, any>;
}

const ARGOSY = {
  client_device_identifier: "argosy-abc",
  name: "Retroid Pocket 5",
  client_version: "3.6.0-beta.1",
  requested_scopes: ["roms.read"],
};

test("Argosy negotiates saves with the device id it was paired with, which the first signed-in request registers", async () => {
  // Argosy keeps the token's `device_id` as its registration and never registers again
  // (`finalizeDeviceAuth`); the pairing request itself cannot store anything.
  const host = new MemoryHost();
  const token = await pairDevice(host, ARGOSY, 7);

  const negotiated = await signedIn("POST", "/api/sync/negotiate", 7, { device_id: token.device_id, saves: [] });
  assert.equal(negotiated.status, 200, JSON.stringify(bodyOf(negotiated)));

  const device = await signedIn("GET", `/api/devices/${encodeURIComponent(token.device_id)}`, 7);
  assert.equal(device.status, 200);
  assert.equal((bodyOf(device) as { name: string }).name, "Retroid Pocket 5");
  assert.equal((bodyOf(device) as { client_version: string }).client_version, "3.6.0-beta.1");
  assert.equal((await new DeviceStore(host.kv, signedInAs("7")).get(token.device_id))?.viewer, "7", "the device belongs to the approver");
});

test("a pairing code made on Connect apps exchanges for Ether's token, and a bad one is refused", async () => {
  const host = new MemoryHost();
  const code = host.pairing.makeCode(3);
  assert.equal(code.length, 8, "Argosy's code field takes exactly 8 characters");
  // Argosy groups the code in fours with a dash; the exchange takes it either way.
  const exchanged = await pairing(host, "/api/client-tokens/exchange", { code: `${code.slice(0, 4)}-${code.slice(4)}` });
  assert.equal(exchanged.status, 200);
  const body = bodyOf(exchanged) as Record<string, any>;
  assert.equal(host.pairing.tokens.get(body.raw_token), 3);
  assert.equal(typeof body.id, "number");
  assert.notEqual(body.id, 0, "Argosy's model declares the id non-null");

  const reused = await pairing(host, "/api/client-tokens/exchange", { code });
  assert.equal(reused.status, 400, "a code is good once");
});

test("a device signed in by code registers itself, and negotiates with that registration", async () => {
  const host = new MemoryHost();
  await pairing(host, "/api/client-tokens/exchange", { code: host.pairing.makeCode(3) });
  const registered = bodyOf(await signedIn("POST", "/api/devices", 3, { name: "Retroid Pocket 5", client_version: "3.6.0" })) as Record<string, any>;
  const negotiated = await signedIn("POST", "/api/sync/negotiate", 3, { device_id: registered.device_id, saves: [] });
  assert.equal(negotiated.status, 200);
});

test("a request that runs out, or a device code never handed out, is expired_token", async () => {
  const host = new MemoryHost();
  const started = bodyOf(await pairing(host, "/api/auth/device/init", GROUT)) as Record<string, any>;
  host.pairing.expire(started.user_code);
  const expired = await pairing(host, "/api/auth/device/token", { device_code: started.device_code });
  assert.equal((bodyOf(expired) as { detail: string }).detail, "expired_token");

  for (const device_code of ["", "ether-device:dev-1", `${started.device_code.split(".")[0]}.`]) {
    const made = await pairing(host, "/api/auth/device/token", { device_code });
    assert.equal(made.status, 400);
    assert.equal((bodyOf(made) as { detail: string }).detail, "expired_token", device_code);
  }
});

test("the device flow and the code exchange answer only as pairing paths: nothing pairs a device without a person", async () => {
  const host = new MemoryHost();
  configure({ host, catalogue });
  for (const path of PAIRING_PATHS) {
    const signedInCall = await signedIn("POST", path, 1, { code: "ABCD1234", device_code: "x" });
    assert.equal(signedInCall.status, 404, path);
  }
  assert.deepEqual(host.pairing.initiated, []);
});

test("the manifest asks for an Ether token and declares exactly the pairing and public routes, and Argosy's code length", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"));
  const adapter = manifest.ether.contributes.frontendAdapters[0];
  assert.equal(adapter.auth, "ether_token");
  assert.deepEqual([...adapter.pairingPaths].sort(), [...PAIRING_PATHS].sort());
  assert.deepEqual([...adapter.publicPaths].sort(), [...PUBLIC_PATHS].sort());
  assert.equal(adapter.pairingCodeLength, PAIRING_CODE_LENGTH);
  assert.equal(PAIRING_CODE_LENGTH, 8);
});

/** An uncredentialed GET Ether relays to a public path: no viewer, and no host call at all. */
async function publicGet(host: MemoryHost, subpath: string, agent: string) {
  configure({ host: publicOnly(host), catalogue });
  try {
    return await dispatch({ method: "GET", path: `/ether/v1/frontend/romm/.public${subpath}`, headers: { "User-Agent": agent } });
  } finally {
    configure({ host, catalogue });
  }
}

test("Grout's and Argosy's uncredentialed heartbeat answers RomM's version with no host call", async () => {
  for (const agent of ["Go-http-client/1.1", "okhttp/4.12.0"]) {
    const host = new MemoryHost();
    const answered = await publicGet(host, "/api/heartbeat", agent);
    assert.equal(answered.status, 200, agent);
    assert.equal((bodyOf(answered) as { SYSTEM: { VERSION: string } }).SYSTEM.VERSION, "5.5.2");
  }
});

test("a public path answers only the heartbeat", async () => {
  const host = new MemoryHost();
  const other = await publicGet(host, "/api/roms", "Go-http-client/1.1");
  assert.equal(other.status, 404);
});

test("the local servers stand in for Ether's proxy: uncredentialed is refused except a POST to a pairing path or a GET to a public one", () => {
  const double = new MemoryHost().pairing;
  for (const subpath of PUBLIC_PATHS) {
    const relayed = throughEther(double, { method: "GET", subpath, headers: {} });
    assert.ok(!relayed.refused);
    assert.equal(relayed.path, `/ether/v1/frontend/romm/.public${subpath}`);
    assert.deepEqual(throughEther(double, { method: "POST", subpath, headers: {} }), { refused: true, status: 401 });
  }
  const cases = [["GET", "/api/roms"], ["POST", "/api/devices"], ["GET", "/api/auth/device/init"]] as const;
  for (const [method, subpath] of cases) {
    assert.deepEqual(throughEther(double, { method, subpath, headers: {} }), { refused: true, status: 401 }, `${method} ${subpath}`);
  }
  for (const subpath of PAIRING_PATHS) {
    const relayed = throughEther(double, { method: "POST", subpath, headers: { "X-Ether-Viewer": "9" } });
    assert.ok(!relayed.refused);
    assert.equal(relayed.path, `/ether/v1/frontend/romm/.pairing${subpath}`);
    assert.equal(relayed.headers["X-Ether-Viewer"], undefined, "an inbound viewer header is never copied");
  }
  const token = double.exchangeCode(double.makeCode(4)).token;
  const signed = throughEther(double, { method: "GET", subpath: "/api/roms", headers: { authorization: `Bearer ${token}` } });
  assert.ok(!signed.refused);
  assert.equal(signed.headers["X-Ether-Viewer"], "4");
  assert.equal(throughEther(double, { method: "GET", subpath: "/api/roms", headers: { authorization: "Bearer nope" } }).refused, true);
});

test("a paired device's id fits a KV key, whatever its name is written in", () => {
  for (const name of ["ポータブルゲーム機".repeat(10), '"'.repeat(80), "x".repeat(80)]) {
    const id = pairedDeviceId("secret", { name, platform: name, client: name, version: name });
    assert.ok(`device:v3:1234567:${id}`.length <= 256, `${id.length}`);
    assert.ok(name.startsWith(readPairedId(id)!.name));
  }
});
