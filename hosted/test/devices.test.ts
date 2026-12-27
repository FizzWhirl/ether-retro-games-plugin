// Paired devices, and the save budget they compete for space in.
//
// Two of these tests are ports of defects the sidecar hit, and both fail silently:
// registration that inserts instead of updating fills the table with a new device per
// launch, and a registration response without `device_id` registers successfully and
// hands Grout an empty device.
//
// The rest measure the storage arithmetic, because saves and the packed index share
// one 50 MiB KV quota and nothing in the code would notice if they overran it.

import { saveStore } from "../src/intake/keepsakes.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";
import { configure } from "../src/plugin.ts";
import { dispatch, SIGNED_IN } from "./signed-in.ts";
import { DeviceStore, MAX_DEVICES, registrationPayload } from "../src/intake/devices.ts";
import {
  MAX_SAVE_BYTES,
  SaveStore,
  savePayload,
} from "../src/intake/saves.ts";
import { STATE_BUDGET_BYTES } from "../src/intake/states.ts";
import { base64Encode, utf8Encode } from "../src/sources/bytes.ts";

const SRM = utf8Encode("battery save bytes");

function stores(): { host: MemoryHost; devices: DeviceStore; saves: SaveStore } {
  const host = new MemoryHost();
  return { host, devices: new DeviceStore(host.kv, SIGNED_IN), saves: saveStore(host, SIGNED_IN) };
}

describe("registering a device", () => {
  it("keeps two of one model apart, as RomM does: a client names itself by its model", async () => {
    // It once matched on name and platform, so two handhelds of one model were one device, and what the
    // first had synced hid its newer saves from the second.
    const { devices } = stores();
    const first = await devices.register({ name: "Retroid Pocket 5", platform: "android" });
    const second = await devices.register({ name: "Retroid Pocket 5", platform: "android" });
    assert.notEqual(second.id, first.id);
    assert.equal((await devices.list()).length, 2);
  });

  it("knows a device again by its MAC address, or its host name on its platform", async () => {
    const { devices } = stores();
    const wired = await devices.register({ name: "A", platform: "linux", mac_address: "aa:bb" });
    assert.equal((await devices.register({ name: "Renamed", platform: "linux", mac_address: "aa:bb" })).id, wired.id);
    const named = await devices.register({ name: "B", platform: "linux", hostname: "deck" });
    assert.equal((await devices.register({ name: "C", platform: "linux", hostname: "deck" })).id, named.id);
    assert.notEqual((await devices.register({ name: "B", platform: "windows", hostname: "deck" })).id, named.id);
  });

  it("never forgets one in use, though it only reads and a hundred others register", async () => {
    const { host, devices } = stores();
    configure({ host });
    const used = await devices.register({ name: "Reader", platform: "android" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal((await dispatch({ method: "GET", path: `/api/saves?device_id=${used.id}` })).status, 200);
    for (let n = 0; n <= MAX_DEVICES; n += 1) await devices.register({ name: `D${n}`, platform: "android" });
    assert.ok(await devices.get(used.id));
    assert.equal((await devices.list()).length, MAX_DEVICES);
  });

  it("gives a forgotten handheld its id back when it syncs, since Grout never registers twice", async () => {
    const { host, devices } = stores();
    configure({ host });
    const { id } = await devices.register({ name: "RG35XX", platform: "muos" });
    await devices.remove(id);
    assert.equal((await dispatch({ method: "GET", path: `/api/devices/${id}` })).status, 404, "only a sync brings it back");
    assert.equal((await dispatch({ method: "POST", path: "/api/sync/negotiate", body: { device_id: id, saves: [] } })).status, 200);
    assert.equal((await devices.get(id))?.id, id);
  });

  it("refuses an id that would make a key longer than Ether's KV takes", async () => {
    const { host, devices } = stores();
    configure({ host });
    const long = "\u00e9".repeat(125);
    assert.equal((await dispatch({ method: "POST", path: "/api/devices", body: { id: long, name: "D" } })).status, 422);
    assert.equal((await dispatch({ method: "PUT", path: `/api/devices/${"x".repeat(300)}`, body: {} })).status, 422);
    assert.deepEqual(await devices.list(), []);
    await assert.rejects(async () => await host.kv.put("k".repeat(257), "v"), /quota/, "as Ether does");
  });

  it("forgets the device unseen longest past the most a viewer keeps, with its sync marks", async () => {
    const { host, devices } = stores();
    const at = (n: number) => ({ now: () => new Date(Date.UTC(2026, 0, 1) + n * 60_000) });
    const old = await devices.register({ name: "D", platform: "android" }, at(0));
    const kept = await devices.register({ name: "D", platform: "android" }, at(1));
    await devices.markSynced(5, old.id);
    await devices.seen(kept.id, new Date(Date.UTC(2026, 5, 1)));
    for (let i = 2; i <= MAX_DEVICES; i += 1) await devices.register({ name: "D", platform: "android" }, at(i));
    assert.equal((await devices.list()).length, MAX_DEVICES);
    assert.equal(await devices.get(old.id), null);
    assert.notEqual(await devices.get(kept.id), null, "the one still in use stays");
    assert.deepEqual((await host.kv.list("save:")), []);
  });

  it("updates the device whose id a client sends", async () => {
    const { devices } = stores();
    const first = await devices.register({ name: "RG35XX", platform: "linux" });
    const second = await devices.register({ id: first.id, name: "RG35XX", platform: "linux", client_version: "1.2" });

    assert.equal(second.id, first.id);
    assert.equal((await devices.list()).length, 1);
    assert.equal(second.clientVersion, "1.2", "the newer details still land");
    assert.equal(second.createdAt, first.createdAt);
  });

  it("separates two devices that share a name but not a platform", async () => {
    const { devices } = stores();
    await devices.register({ name: "Same", platform: "linux" });
    await devices.register({ name: "Same", platform: "windows" });
    assert.equal((await devices.list()).length, 2);
  });

  it("keeps an id the client already has", async () => {
    const { devices } = stores();
    const device = await devices.register({ id: "dev-known", name: "RG35XX", platform: "linux" });
    assert.equal(device.id, "dev-known");
  });

  it("defaults the sync mode rather than leaving it blank", async () => {
    const { devices } = stores();
    assert.equal((await devices.register({ name: "A", platform: "linux" })).syncMode, "two_way");
  });

  it("carries both id spellings on registration, because Grout decodes only device_id", async () => {
    const { devices } = stores();
    const payload = registrationPayload(await devices.register({ name: "A", platform: "linux" }));
    assert.equal(payload.device_id, payload.id);
    assert.equal(typeof payload.device_id, "string");
  });

  it("removes a device", async () => {
    const { devices } = stores();
    const device = await devices.register({ name: "A", platform: "linux" });
    assert.equal(await devices.remove(device.id), true);
    assert.equal(await devices.get(device.id), null);
    assert.equal(await devices.remove("nope"), false);
  });
});

describe("save sync marks", () => {
  it("records one mark per device, keeping the latest", async () => {
    const { devices, saves } = stores();
    const record = await saves.put({ romId: 7, fileName: "a.srm", bytes: SRM });
    await devices.markSynced(record.id, "dev-1", { now: () => new Date("2026-11-15T10:00:00Z") });
    await devices.markSynced(record.id, "dev-1", { now: () => new Date("2026-11-15T11:00:00Z") });

    const marks = await devices.syncedBy(record);
    assert.equal(marks.length, 1, "a device marks a save once, not every time");
    assert.equal(marks[0]?.lastSynced, "2026-11-15T11:00:00.000Z");
  });

  it("appears in the save payload with the device name", async () => {
    const { devices, saves } = stores();
    const device = await devices.register({ name: "RG35XX", platform: "linux" });
    const record = await saves.put({ romId: 7, fileName: "a.srm", bytes: SRM });
    await devices.markSynced(record.id, device.id);

    const payload = savePayload(record, {
      syncs: await devices.syncedBy(record),
      deviceNames: new Map([[device.id, device.name]]),
      currentDevice: device.id,
    });
    assert.equal(payload.device_syncs.length, 1);
    assert.equal(payload.device_syncs[0]?.device_name, "RG35XX");
    assert.equal(payload.device_syncs[0]?.is_current, true);
    assert.equal(payload.device_syncs[0]?.is_untracked, false);
  });

  it("marks a mark from a removed device as untracked rather than hiding it", async () => {
    const { devices, saves } = stores();
    const record = await saves.put({ romId: 7, fileName: "a.srm", bytes: SRM });
    await devices.markSynced(record.id, "dev-gone");

    const payload = savePayload(record, { syncs: await devices.syncedBy(record), deviceNames: new Map() });
    // The sync happened; hiding it would lose history a client uses to decide what to push.
    assert.equal(payload.device_syncs[0]?.is_untracked, true);
    assert.equal(payload.device_syncs[0]?.device_name, "");
  });

  it("drops a save's marks when the save is removed", async () => {
    const { host, devices, saves } = stores();
    const record = await saves.put({ romId: 7, fileName: "a.srm", bytes: SRM });
    await devices.markSynced(record.id, "dev-1");
    await saves.remove(record.id);
    assert.deepEqual(await devices.syncedBy(record), []);
    assert.deepEqual(await host.kv.list("save:"), []);
  });
});

describe("the device routes", () => {
  it("registers, lists, reads and deletes", async () => {
    configure({ host: new MemoryHost() });
    const created = await dispatch({
      method: "POST",
      path: "/api/devices",
      body: { name: "RG35XX", platform: "linux" },
    });
    assert.equal(created.status, 200, created.body);
    const device = bodyOf(created) as { id: string; device_id: string };
    assert.equal(device.device_id, device.id);

    const list = await dispatch({ method: "GET", path: "/api/devices" });
    assert.equal((bodyOf(list) as unknown[]).length, 1);

    const one = await dispatch({ method: "GET", path: `/api/devices/${device.id}` });
    assert.equal(one.status, 200);

    // Remote installs: never any queued, so a claim is an empty list (Argosy drains it on every start).
    const claim = await dispatch({ method: "POST", path: `/api/devices/${device.id}/installs/claim` });
    assert.equal(claim.status, 200, claim.body);
    assert.deepEqual(bodyOf(claim), []);
    assert.equal((await dispatch({ method: "POST", path: "/api/devices/nope/installs/claim" })).status, 404);

    assert.equal((await dispatch({ method: "DELETE", path: `/api/devices/${device.id}` })).status, 200);
    assert.equal((await dispatch({ method: "GET", path: `/api/devices/${device.id}` })).status, 404);
  });

  it("restores a device a client PUTs after its record was lost, so its save sync works again", async () => {
    // Measured live after a reset: Argosy PUTs its id on every launch and never registers again,
    // so a 404 here left `sync/negotiate` answering "Device with ID dev-9 not found" for good.
    configure({ host: new MemoryHost() });
    const put = await dispatch({ method: "PUT", path: "/api/devices/dev-9", body: { name: "Pixel", platform: "android", client: "argosy" } });
    assert.equal(put.status, 200, put.body);
    assert.equal((bodyOf(put) as { id: string }).id, "dev-9", "the client's own id is kept");
    assert.equal((await dispatch({ method: "GET", path: "/api/devices/dev-9" })).status, 200);
    const claim = await dispatch({ method: "POST", path: "/api/devices/dev-9/installs/claim" });
    assert.equal(claim.status, 200, claim.body);
  });

  it("never hands a new device an id already in use", async () => {
    const { devices } = stores();
    const restored = await devices.register({ id: "dev-2", name: "Restored", platform: "android" });
    const fresh = await devices.register({ name: "New", platform: "linux" });
    assert.notEqual(fresh.id, restored.id);
    await devices.remove("dev-2");
    const next = await devices.register({ name: "Another", platform: "linux" });
    assert.notEqual(next.id, fresh.id);
  });

  it("gives a new device a random id that says nothing of how many devices there are", async () => {
    // Sequential `dev-N` ids were one numbering for every viewer, so a new id told a viewer how many
    // devices the others had registered, and an id could be guessed.
    const { devices } = stores();
    const ids = [];
    for (const name of ["One", "Two", "Three"]) ids.push((await devices.register({ name, platform: "linux" })).id);
    for (const id of ids) assert.match(id, /^dev-[0-9a-f]{32}$/);
    assert.equal(new Set(ids).size, ids.length);
  });

  it("marks a save downloaded and then reports the device on that save", async () => {
    configure({ host: new MemoryHost() });
    const deviceBody = await dispatch({ method: "POST", path: "/api/devices", body: { name: "RG35XX", platform: "linux" } });
    const device = bodyOf(deviceBody) as { id: string };

    const saveBody = await dispatch({
      method: "POST",
      path: "/api/saves",
      body: { rom_id: 7, file_name: "a.srm", data: base64Encode(SRM) },
    });
    const record = bodyOf(saveBody) as { id: number };

    const marked = await dispatch({ method: "POST", path: `/api/saves/${record.id}/downloaded?device_id=${device.id}` });
    assert.equal(marked.status, 200, marked.body);

    const fetched = await dispatch({ method: "GET", path: `/api/saves/${record.id}?device_id=${device.id}` });
    const payload = bodyOf(fetched) as { device_syncs: Array<{ device_id: string; is_current: boolean }> };
    assert.equal(payload.device_syncs.length, 1);
    assert.equal(payload.device_syncs[0]?.device_id, device.id);
    assert.equal(payload.device_syncs[0]?.is_current, true);
  });

  it("refuses a mark with no device, or an unknown one", async () => {
    configure({ host: new MemoryHost() });
    const saveBody = await dispatch({
      method: "POST",
      path: "/api/saves",
      body: { rom_id: 7, file_name: "a.srm", data: base64Encode(SRM) },
    });
    const record = bodyOf(saveBody) as { id: number };

    assert.equal((await dispatch({ method: "POST", path: `/api/saves/${record.id}/downloaded` })).status, 400);
    assert.equal(
      (await dispatch({ method: "POST", path: `/api/saves/${record.id}/downloaded?device_id=ghost` })).status,
      400,
    );
  });
});

describe("the storage budget", () => {
  it("leaves saves a share of the durable namespace that states cannot take (ADR-0056)", () => {
    const GiB = 1024 * 1024 * 1024;
    assert.ok(MAX_SAVE_BYTES >= 8 * 1024 * 1024, "a PS2 memory card is accepted");
    // At 128 KB a GBA or PS1 card, the reserve alone holds a thousand saves.
    assert.ok(GiB - STATE_BUDGET_BYTES >= 128 * 1024 * 1024);
    assert.ok(STATE_BUDGET_BYTES < GiB);
  });
});
