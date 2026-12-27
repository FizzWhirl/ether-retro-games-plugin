// Requests that overlap on the same bytes or the same slot (ADR-0118): whatever order their calls to Ether
// fall in, a save, state or screenshot that was answered is there with its bytes, and bytes nothing names go.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Host } from "../src/host.ts";
import { keptBytes, saveStore, screenshotStore, stateStore } from "../src/intake/keepsakes.ts";
import { MAX_SLOT_VERSIONS } from "../src/intake/saves.ts";
import { utf8Encode } from "../src/sources/bytes.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { interleavedHost } from "./interleaved-kv.ts";
import { SIGNED_IN, signedInAs } from "./signed-in.ts";
import { swept } from "./swept.ts";
import { contentOf } from "./kept-content.ts";

const TRIALS = 150;
const has = (host: MemoryHost, ref: string): boolean => host.durable.has(ref.replace("durable:", ""));
const bytes = (text: string) => ({ bytes: utf8Encode(text) });
const slot = (text: string) => ({ romId: 1, fileName: "g.srm", slot: "autosave", ...bytes(text) });

/** Run two requests at once, each on its own view of one store, over many orders. */
async function overlapped(before: (host: MemoryHost) => Promise<void>, a: (host: Host) => Promise<unknown>, b: (host: Host) => Promise<unknown>, after: (host: MemoryHost) => Promise<void>): Promise<void> {
  for (let seed = 1; seed <= TRIALS; seed += 1) {
    const host = new MemoryHost();
    await before(host);
    await Promise.all([a(interleavedHost(host, seed)), b(interleavedHost(host, seed + TRIALS))]);
    await after(host);
    await swept(host);
    await after(host);
    assert.deepEqual(await host.kv.list("bytes:"), [], "nothing is left noted");
  }
}

/** Every ref a record names has its bytes. */
async function sound(host: MemoryHost, refs: string[]): Promise<void> {
  for (const ref of refs) assert.ok(has(host, ref), "a record without its bytes");
}

describe("overlapping requests", () => {
  it("going back to a slot's oldest version while another upload prunes it keeps both", async () => {
    await overlapped(
      async (host) => {
        for (let n = 0; n < MAX_SLOT_VERSIONS; n += 1) await saveStore(host, SIGNED_IN).put(slot(`v${n}`));
      },
      async (host) => await saveStore(host, SIGNED_IN).put(slot("v0")),
      async (host) => await saveStore(host, SIGNED_IN).put(slot("new")),
      async (host) => {
        const saves = saveStore(host, SIGNED_IN);
        const held = await saves.list();
        const text = await Promise.all(held.map(async (save) => new TextDecoder().decode((await contentOf(host, saves, save.id))!)));
        assert.ok(text.includes("v0") && text.includes("new"), text.join(" "));
      },
    );
  });

  for (const [what, upload] of Object.entries({
    save: async (host: Host) => (await saveStore(host, SIGNED_IN).put({ romId: 2, fileName: "b.srm", ...bytes("same") })).blob,
    state: async (host: Host) => (await stateStore(host, SIGNED_IN).add({ romId: 2, platformSlug: "gb", fileName: "b", ...bytes("same") })).blob,
    screenshot: async (host: Host) => (await screenshotStore(host, SIGNED_IN).put({ romId: 2, platformSlug: "gb", fileName: "b.png", ...bytes("same") })).blob,
  })) {
    it(`a ${what} of the same bytes keeps them while their only other name is deleted, and storage is full enough to clear at once`, async () => {
      let ref = "";
      await overlapped(
        async (host) => void (await saveStore(host, signedInAs("9")).put({ romId: 1, fileName: "a.srm", ...bytes("same") })),
        async (host) => {
          const saves = saveStore(host, signedInAs("9"));
          await saves.remove((await saves.list())[0]!.id);
          await keptBytes(host).sweep({ urgent: true });
        },
        async (host) => (ref = await upload(host)),
        async (host) => await sound(host, [ref]),
      );
    });
  }

  it("two replacements of one save leave no bytes behind", async () => {
    await overlapped(
      async (host) => void (await saveStore(host, SIGNED_IN).put({ romId: 1, fileName: "a.srm", ...bytes("old") })),
      async (host) => await saveStore(host, SIGNED_IN).put({ romId: 1, fileName: "a.srm", ...bytes("one") }),
      async (host) => await saveStore(host, SIGNED_IN).put({ romId: 1, fileName: "a.srm", ...bytes("two") }),
      async (host) => {
        const [save, ...more] = await saveStore(host, SIGNED_IN).list();
        assert.equal(more.length, 0);
        await sound(host, [save!.blob]);
        await swept(host);
        assert.equal(host.durable.size, 1);
      },
    );
  });
});

describe("bytes a request may no longer need", () => {
  it("stay until their grace is over, and only go when nothing names them by then", async () => {
    const host = new MemoryHost();
    const saves = saveStore(host, SIGNED_IN);
    const save = await saves.put({ romId: 1, fileName: "a.srm", ...bytes("a") });
    await saves.remove(save.id);
    await keptBytes(host).sweep();
    assert.ok(has(host, save.blob), "within its grace");
    const again = await saves.put({ romId: 2, fileName: "b.srm", ...bytes("a") });
    await swept(host);
    assert.ok(has(host, again.blob), "named again");
    await saves.remove(again.id);
    await swept(host);
    assert.equal(host.durable.size, 0);
  });

  it("of an upload that died before its record go too", async () => {
    const host = new MemoryHost();
    const dying = interleavedHost(host, 1);
    dying.kv = { ...host.kv, put: async (key, value) => {
      if (key.startsWith("save:")) throw new Error("the call was stopped");
      await host.kv.put(key, value);
    } };
    await assert.rejects(saveStore(dying, SIGNED_IN).put({ romId: 1, fileName: "a.srm", ...bytes("a") }));
    assert.equal(host.durable.size, 1);
    await swept(host);
    assert.equal(host.durable.size, 0);
  });

  it("are cleared by the maintenance job, with every key of the plugin's storage in use", async () => {
    const host = new MemoryHost();
    const saves = saveStore(host, SIGNED_IN);
    await saves.remove((await saves.put({ romId: 1, fileName: "a.srm", ...bytes("a") })).id);
    host.kvQuotaKeys = (await host.kv.list("")).length;
    await swept(host);
    assert.equal(host.durable.size, 0);
    assert.deepEqual(await host.kv.list("bytes:"), []);
  });
});

describe("an upload that failed or died part-way", () => {
  /** The host as a request sees it whose KV calls fail from when `over` says so. */
  const until = (host: MemoryHost, over: (key: string, call: "get" | "put" | "list" | "delete") => boolean): Host => {
    const { get, put, list } = host.kv;
    const check = (key: string, call: "get" | "put" | "list" | "delete"): void => {
      if (over(key, call)) throw new Error("database is locked");
    };
    return Object.assign(Object.create(host) as Host, {
      kv: {
        ...host.kv,
        get: async (key: string) => (check(key, "get"), await get(key)),
        put: async (key: string, value: string) => (check(key, "put"), await put(key, value)),
        list: async (prefix = "") => (check(prefix, "list"), await list(prefix)),
        delete: async (key: string) => (check(key, "delete"), await host.kv.delete(key)),
      },
    });
  };

  it("leaves neither the new bytes nor those it replaced behind, and the save as it was", async () => {
    for (const undoFails of [false, true]) {
      const host = new MemoryHost();
      const old = await saveStore(host, SIGNED_IN).put({ romId: 1, fileName: "a.srm", ...bytes("old") });
      await swept(host); // The first upload's own note would cover for the second's.
      let stored = false;
      const failing = until(host, (key, call) => {
        if (stored && !undoFails && call === "list") return !(stored = false);
        if (stored && undoFails && !key.startsWith("bytes:v1:note:")) return true;
        if (call === "put" && key.startsWith("save:")) stored = true;
        return false;
      });
      await assert.rejects(saveStore(failing, SIGNED_IN).put({ romId: 1, fileName: "a.srm", ...bytes("new") }));
      await swept(host);
      const [save] = await saveStore(host, SIGNED_IN).list();
      assert.equal(host.durable.size, 1, "the blob that leaked was the replaced one");
      assert.ok(has(host, save!.blob));
      if (!undoFails) assert.equal(save!.blob, old.blob, "answered as failed, so not stored");
    }
  });

  it("leaves no save without its bytes: the slot's version before is the newest again", async () => {
    const host = new MemoryHost();
    const saves = saveStore(host, SIGNED_IN);
    await saves.put(slot("v1"));
    await saves.remove((await saves.put({ romId: 5, fileName: "t.srm", ...bytes("new") })).id);
    // The record lands after a clearing looked and deleted, and the request is stopped before it can look again.
    let dead = false;
    const dying = until(host, () => dead);
    const put = dying.kv.put;
    dying.kv.put = async (key, value) => {
      const record = key.startsWith("save:");
      if (record) await keptBytes(host).sweep({ urgent: true });
      await put(key, value);
      dead = record;
    };
    await assert.rejects(saveStore(dying, SIGNED_IN).put(slot("new")));
    assert.equal((await saves.list(1)).length, 2);
    await swept(host);
    const left = await saves.list(1);
    assert.deepEqual(left.map((save) => has(host, save.blob)), [true]);
  });

  it("keeps a state whose thumbnail alone lost its bytes, and takes the next one over it", async () => {
    const host = new MemoryHost();
    const states = stateStore(host, SIGNED_IN);
    const state = { romId: 1, platformSlug: "gb", fileName: "g.state" };
    const held = await states.add({ ...state, ...bytes("v1"), shot: { fileName: "g.png", ...bytes("shot") } });
    await host.cache.delete(held.shot!.blob);
    await host.kv.put(`bytes:v1:note:${Date.now()}:dead`, JSON.stringify({ kept: [held.blob, held.shot!.blob], dropped: [] }));
    await swept(host);
    assert.deepEqual((await states.records([1])).map((left) => left.id), [held.id]);
    const next = await states.add({ ...state, ...bytes("v2") });
    assert.deepEqual([next.id, next.shot], [held.id, null]);
    assert.ok(has(host, next.blob));
  });
});

/** Run with a clock that moves at each look, so waiting takes no time, and answer how long it seemed. */
async function hurried(work: (skip: (ms: number) => void) => Promise<void>): Promise<number> {
  const real = Date.now;
  const began = real();
  let now = began;
  Date.now = () => (now += 20);
  try {
    await work((ms) => (now += ms));
  } finally {
    Date.now = real;
  }
  return now - began;
}

describe("an upload that waits for a clearing", () => {
  it("goes on once the clearing must be over, though its request died", async () => {
    const host = new MemoryHost();
    await host.kv.put(`bytes:v1:clearing:${Date.now()}:dead`, "1");
    const took = await hurried(async () => void (await saveStore(host, SIGNED_IN).put({ romId: 1, fileName: "a.srm", ...bytes("a") })));
    assert.ok(took > 5_000 && took < 16_000, `${took} ms`);
  });

  it("is refused as retryable, with nothing stored, rather than run into Ether's 30 s", async () => {
    const host = new MemoryHost();
    const put = host.kv.put;
    const took = await hurried(async (skip) => {
      host.kv.put = async (key, value) => {
        await put(key, value);
        if (!key.startsWith("bytes:v1:note:") || (await host.kv.list("bytes:v1:clearing:")).length > 0) return;
        skip(10_000); // Ether's writer was busy, and then a clearing began.
        await put(`bytes:v1:clearing:${Date.now()}:other`, "1");
      };
      await assert.rejects(saveStore(host, SIGNED_IN).put({ romId: 1, fileName: "a.srm", ...bytes("a") }), { status: 503, message: /send it again/ });
    });
    assert.ok(took < 20_000, `${took} ms`);
    assert.deepEqual(await saveStore(host, SIGNED_IN).list(), []);
  });
});

describe("a clearing that died", () => {
  it("dated ahead, by a clock since set back, holds up nothing and is taken away", async () => {
    const host = new MemoryHost();
    await host.kv.put(`bytes:v1:clearing:${Date.now() + 3_600_000}:dead`, "1");
    const took = await hurried(async () => void (await saveStore(host, SIGNED_IN).put({ romId: 1, fileName: "a.srm", ...bytes("a") })));
    assert.ok(took < 5_000, `${took} ms`);
    await keptBytes(host).sweep();
    assert.deepEqual(await host.kv.list("bytes:v1:clearing:"), []);
  });


  it("does not hold up an upload once its time is over, and is taken away", async () => {
    const host = new MemoryHost();
    await host.kv.put(`bytes:v1:clearing:${Date.now() - 60_000}:dead`, "1");
    const began = Date.now();
    await saveStore(host, SIGNED_IN).put({ romId: 1, fileName: "a.srm", ...bytes("a") });
    assert.ok(Date.now() - began < 1_000);
    await swept(host);
    assert.deepEqual(await host.kv.list("bytes:v1:clearing:"), []);
  });
});
