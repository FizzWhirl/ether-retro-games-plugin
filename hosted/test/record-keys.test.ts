// One KV key per record (ADR-0118): two writes at the same moment both stay, and an id is never used twice.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DeviceStore } from "../src/intake/devices.ts";
import { saveStore, screenshotStore, stateStore } from "../src/intake/keepsakes.ts";
import { unusedId } from "../src/intake/record-keys.ts";
import { SyncSessionStore } from "../src/intake/sync.ts";
import { CollectionStore } from "../src/intake/user-collections.ts";
import type { Host } from "../src/host.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { interleaved } from "./interleaved-kv.ts";
import { SIGNED_IN, signedInAs } from "./signed-in.ts";

/** One write by request `n`: the id it was answered, and how to see it is still there. */
type Write = (host: Host, n: number) => Promise<{ id: number | string; held: () => Promise<boolean> }>;

const WRITES: Record<string, Write> = {
  saves: async (host, n) => {
    const store = saveStore(host, SIGNED_IN);
    const { id } = await store.put({ romId: n + 1, fileName: "g.srm", slot: "autosave", bytes: utf8Encode(`save ${n}`) });
    return { id, held: async () => (await store.get(id))?.romId === n + 1 && (await store.list()).some((save) => save.id === id) };
  },
  states: async (host, n) => {
    const store = stateStore(host, SIGNED_IN);
    const { id } = await store.add({ romId: 1, platformSlug: "gb", fileName: `${n}.state`, bytes: utf8Encode(`state ${n}`) });
    return { id, held: async () => (await store.get(id))?.fileName === `${n}.state` };
  },
  screenshots: async (host, n) => {
    const store = screenshotStore(host, SIGNED_IN);
    const { id } = await store.put({ romId: 1, platformSlug: "gb", fileName: `${n}.png`, bytes: utf8Encode(`shot ${n}`) });
    return { id, held: async () => (await store.list(1)).some((shot) => shot.id === id && shot.fileName === `${n}.png`) };
  },
  collections: async (host, n) => {
    const store = new CollectionStore(host.kv, SIGNED_IN);
    const { id } = (await store.create({ name: `c${n}` })).record;
    return { id, held: async () => (await store.list()).some((entry) => entry.id === id && entry.name === `c${n}`) };
  },
  devices: async (host, n) => {
    const store = new DeviceStore(host.kv, SIGNED_IN);
    const { id } = await store.register({ name: `d${n}`, platform: "android" });
    return { id, held: async () => (await store.list()).some((device) => device.id === id) };
  },
  "sync sessions": async (host, n) => {
    const store = new SyncSessionStore(host.kv, SIGNED_IN);
    const { id } = await store.open(`d${n}`, 0);
    return { id, held: async () => (await store.get(id))?.deviceId === `d${n}` };
  },
  "sync marks on one save": async (host, n) => {
    const store = new DeviceStore(host.kv, SIGNED_IN);
    await store.markSynced(9, `d${n}`);
    return { id: `d${n}`, held: async () => (await store.syncedBy({ id: 9, updatedAt: "", contentHash: "" })).some((mark) => mark.deviceId === `d${n}`) };
  },
};

describe("two writes at the same moment", () => {
  for (const [what, write] of Object.entries(WRITES)) {
    it(`both stay: ${what}`, async () => {
      for (let seed = 0; seed < 40; seed += 1) {
        const memory = new MemoryHost();
        const host: Host = Object.assign(Object.create(memory) as Host, { kv: interleaved(memory.kv, seed) });
        const written = await Promise.all([write(host, 0), write(host, 1)]);
        assert.notEqual(written[0]!.id, written[1]!.id, `trial ${seed}`);
        for (const { held } of written) assert.equal(await held(), true, `trial ${seed} lost one`);
      }
    });
  }
});

describe("an id", () => {
  it("is not handed out again after a delete, so a client that remembers it is told 404", async () => {
    const host = new MemoryHost();
    const saves = saveStore(host, SIGNED_IN);
    const save = await saves.put({ romId: 1, fileName: "a.srm", bytes: utf8Encode("a") });
    await saves.remove(save.id);
    assert.notEqual((await saves.put({ romId: 2, fileName: "b.srm", bytes: utf8Encode("b") })).id, save.id);
    const states = stateStore(host, SIGNED_IN);
    const state = await states.add({ romId: 1, platformSlug: "gb", fileName: "a", bytes: utf8Encode("a") });
    await states.remove(state.id);
    await states.add({ romId: 2, platformSlug: "gb", fileName: "b", bytes: utf8Encode("b") });
    assert.equal(await states.replace(state.id, { bytes: utf8Encode("a2") }), null);
  });

  it("fits the 32-bit int of Grout's ARM builds, and is no one's already", () => {
    for (let n = 0; n < 500; n += 1) {
      const id = unusedId([]);
      assert.ok(Number.isInteger(id) && id > 0 && id < 2 ** 31);
      assert.notEqual(unusedId([`save:v3:record:1:${id}`]), id);
    }
  });

  it("names one viewer's record: a viewer whose id starts with another's is not listed with them", async () => {
    const host = new MemoryHost();
    await saveStore(host, signedInAs("11")).put({ romId: 1, fileName: "a.srm", bytes: utf8Encode("a") });
    assert.deepEqual(await saveStore(host, signedInAs("1")).list(), []);
  });
});

describe("a record Ether's KV has no room for", () => {
  it("is refused with 507 and leaves no bytes behind", async () => {
    const host = new MemoryHost();
    host.kvQuotaKeys = 0;
    const full = (caught: unknown) => (caught as { status?: number }).status === 507;
    await assert.rejects(saveStore(host, SIGNED_IN).put({ romId: 1, fileName: "a.srm", bytes: utf8Encode("a") }), full);
    await assert.rejects(stateStore(host, SIGNED_IN).add({ romId: 1, platformSlug: "gb", fileName: "a", bytes: utf8Encode("b") }), full);
    await assert.rejects(screenshotStore(host, SIGNED_IN).put({ romId: 1, platformSlug: "gb", fileName: "a.png", bytes: utf8Encode("c") }), full);
    assert.equal(host.durable.size, 0);
  });
});
