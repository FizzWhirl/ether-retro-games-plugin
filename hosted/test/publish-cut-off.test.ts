// A publish destroyed or stopped at any point, then another: what Ether holds comes right again.
import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { Publisher, planKey } from "../src/intake/publish.ts";
import { KIND_KEY } from "../src/library.ts";
import { readPlatformState, publishWork } from "../src/intake/platform-state.ts";
import { ITEM_SHAPE } from "../src/intake/items.ts";
import { oneGameOneRomSettings } from "../src/settings.ts";
import { selectionFingerprint, selectionFrom } from "../src/intake/one-game-one-rom.ts";
const make = (n: number, title: (i: number) => string, from = 0): any[] => Array.from({ length: n }, (_, i) => ({
  id: from + i + 1, title: title(from + i + 1),
  parts: [{ rom: `Game ${i + 1}.gb`, size: 1024, sha1: "a".repeat(36) + String(from + i + 1).padStart(4, "0"), crc32: "11111111", region: "USA", revision: "" }],
}));
const storeOf = (games: any[], builtAt: string): any => {
  const meta = { slug: "gb", label: "Game Boy", games: games.length, records: games.length, shaShards: 1, crcShards: 1, gameShards: 1, idBuckets: [0], builtAt, rejected: 0, source: { url: "https://x.test/gb.xml", authority: "mame", license: "", header: "" } };
  return { platform: async () => meta, games: async (_: string, o: number, n: number) => games.slice(o, o + n), platforms: async () => [meta], meta: async () => ({ platforms: { gb: meta } }), lost: async () => false, probe: async () => true };
};
const D1 = "2026-11-15T00:00:00Z", D2 = "2026-11-16T00:00:00Z", D3 = "2026-11-17T00:00:00Z";
const titles = (h: any) => h.storedItems(KIND_KEY).map((i: any) => i.title).sort();
const never = () => new Promise<never>(() => {});
/** Destroyed call: from the moment `die()` is called no host call lands or returns. */
function killable(host: any) {
  let dead = false; const undo: Array<() => void> = [];
  for (const [svc, names] of [["kv", ["get", "put", "delete"]], ["cache", ["put", "read"]], ["kinds", ["upsert", "delete"]]] as const)
    for (const n of names) { const real = host[svc][n]; undo.push(() => { host[svc][n] = real; }); host[svc][n] = (...a: any[]) => dead ? never() : real.apply(host[svc], a); }
  return { die: () => { dead = true; }, undo: () => undo.forEach((f) => f()) };
}
async function runKilled(host: any, store: any, opts: { upsertsBeforeDeath?: number; deletesBeforeDeath?: number; putKeyThenDie?: string; ms?: number }) {
  const k = killable(host); let clock = 0, ups = 0, dels = 0;
  const up = host.kinds.upsert, del = host.kinds.delete, put = host.kv.put;
  let done!: () => void; const died = new Promise<void>((r) => { done = r; });
  host.kinds.upsert = async (...a: any[]) => { const o = await up(...a); clock += opts.ms ?? 10_000; if (++ups === opts.upsertsBeforeDeath) { k.die(); done(); return never(); } return o; };
  host.kinds.delete = async (...a: any[]) => { const o = await del(...a); clock += opts.ms ?? 10_000; if (++dels === opts.deletesBeforeDeath) { k.die(); done(); return never(); } return o; };
  host.kv.put = async (key: string, v: string) => { await put(key, v); if (key === opts.putKeyThenDie) { k.die(); done(); return never(); } };
  const p = new Publisher(host, store, { now: () => clock }).publish("gb").then(() => "finished");
  assert.notEqual(await Promise.race([p, died.then(() => "killed")]), "finished", "the kill happened");
  k.undo();
}
const settle = async (h: any, s: any) => { for (let i = 0; i < 4; i++) await new Publisher(h, s).publish("gb"); };

it("kill after a checkpoint inside a window: A, B killed, A again", async () => {
  const h: any = new MemoryHost(); const a = make(100, (i) => `Game ${i}`);
  await new Publisher(h, storeOf(a, D1)).publish("gb"); const before = titles(h);
  await runKilled(h, storeOf(make(100, (i) => `Renamed ${i}`), D2), { upsertsBeforeDeath: 6 });
  await settle(h, storeOf(a, D3));
  assert.deepEqual(titles(h).filter((t: string) => t.startsWith("Renamed")), []); assert.deepEqual(titles(h), before);
});
it("the same in a first publish: orphans", async () => {
  const h: any = new MemoryHost();
  await runKilled(h, storeOf(make(100, (i) => `Game ${i}`), D1), { upsertsBeforeDeath: 6 });
  await settle(h, storeOf(make(20, (i) => `Game ${i}`), D2));
  assert.equal(h.storedItems(KIND_KEY).length, 20);
});
it("kill after a checkpoint inside a group of deletes, then the games come back", async () => {
  const h: any = new MemoryHost(); const a = make(300, (i) => `Game ${i}`);
  await new Publisher(h, storeOf(a, D1)).publish("gb");
  await runKilled(h, storeOf(a.slice(0, 20), D2), { deletesBeforeDeath: 6 });
  await settle(h, storeOf(a, D3));
  assert.equal(h.storedItems(KIND_KEY).length, 300);
});
it("kill between the new plan and its cursor", async () => {
  const h: any = new MemoryHost();
  await new Publisher(h, storeOf(make(60, (i) => `Game ${i}`), D1)).publish("gb");
  const b = storeOf(make(60, (i) => `Renamed ${i}`), D2);
  await runKilled(h, b, { putKeyThenDie: planKey("gb") });
  await settle(h, b);
  assert.equal(titles(h).filter((t: string) => t.startsWith("Renamed")).length, 60);
});
for (const back of [D1, D3]) it("removals after a change taken back, builtAt " + (back === D1 ? "the recorded one" : "new (control)"), async () => {
  const h: any = new MemoryHost(); const a = make(1000, (i) => `Game ${i}`);
  await new Publisher(h, storeOf(a, D1)).publish("gb");
  const put = h.kv.put; h.kv.put = async (k: string, v: string) => { if (k === "publish:v1:gb") throw new Error("refused"); return put.call(h.kv, k, v); };
  await new Publisher(h, storeOf([...a, ...make(300, (i) => `New ${i}`, 1000)], D2)).publish("gb").catch(() => 0); h.kv.put = put;
  let clock = 0; const s = storeOf(a, back); const g = s.games; let read = 0;
  s.games = async (sl: string, o: number, n: number) => { read += Math.min(n, 1000 - o); clock += Math.min(n, 1000 - o) * 12; return g(sl, o, n); };
  const del = h.kinds.delete; h.kinds.delete = async (...x: any[]) => { clock += 3_000; return del(...x); };
  let calls = 0, r: any; do { r = await new Publisher(h, s, { now: () => clock }).publish("gb", { deadlineAt: clock + 15_000 }); calls++; } while (r.partial && calls < 200);
  assert.equal(h.storedItems(KIND_KEY).length, 1000);
  assert.ok(calls <= 5 && read <= 2000, `${calls} calls, ${read} games read`);
});
it("real 1G1R switched on, cut off in its deletes, switched off again", async () => {
  const h: any = new MemoryHost(); let set: any = {}; h.settings.get = () => set;
  const a = Array.from({ length: 200 }, (_, i) => ({ ...make(1, () => `Game ${i >> 1} (${i % 2 ? "Europe" : "USA"})`, i)[0] }));
  const s = storeOf(a, D1);
  await new Publisher(h, s).publish("gb"); assert.equal(h.storedItems(KIND_KEY).length, 200);
  set = { oneGameOneRomEnabled: true };
  let clock = 0; const del = h.kinds.delete; h.kinds.delete = async (...x: any[]) => { clock += 5_000; return del(...x); };
  let r: any; for (let i = 0; i < 6; i++) { r = await new Publisher(h, s, { now: () => clock }).publish("gb", { deadlineAt: clock + 8_000 }); if (r.removed > 0) break; }
  assert.ok(r.removed > 0 && r.partial, "cut off among its deletes");
  h.kinds.delete = del; set = {};
  const rec = JSON.parse(await h.kv.get("publish:v1:gb"));
  const state = await readPlatformState(h, s, { platforms: { gb: { state: "ingested", at: D1 } } } as any, { slug: "gb" });
  const work = publishWork(state, { now: 0, shape: ITEM_SHAPE, selection: selectionFingerprint(selectionFrom({ oneGameOneRom: oneGameOneRomSettings({}) })), archiveAccount: false, art: rec.art } as any);
  assert.notEqual(work, null);
});
it("maintenance never asks for the change that was taken back", async () => {
  const h: any = new MemoryHost(); const a = make(60, (i) => `Game ${i} (USA)`);
  await new Publisher(h, storeOf(a, D1)).publish("gb"); 
  const rec = JSON.parse(await h.kv.get("publish:v1:gb"));
  await runKilled(h, storeOf(a.slice(0, 5), D1 + "x"), { deletesBeforeDeath: 2 });
  assert.equal(h.storedItems(KIND_KEY).length, 10);
  const state = await readPlatformState(h, storeOf(a, D1), { platforms: { gb: { state: "ingested", at: D1 } } } as any, { slug: "gb" });
  const work = publishWork(state, { now: 0, shape: ITEM_SHAPE, selection: rec.selection, archiveAccount: false, art: rec.art } as any);
  assert.notEqual(await h.kv.get("pubopen:v1:gb"), null, "the note stands");
  assert.notEqual(work, null, "maintenance has work to do");
});
it("note is all that names a killed first publish's items", async () => {
  const h: any = new MemoryHost(); const put = h.cache.put;
  h.cache.put = (...a: any[]) => { if (String(a[1]).includes("publish-plan")) throw new Error("cache refused"); return put.apply(h.cache, a); };
  await runKilled(h, storeOf(make(60, (i) => `Game ${i}`), D1), { upsertsBeforeDeath: 2, ms: 1 });
  h.cache.put = put;
  assert.ok(h.storedItems(KIND_KEY).length > 0);
  assert.equal(await new Publisher(h, storeOf([], D1)).mayHoldGames("gb"), true);
});
const left = (h: any) => titles(h).filter((t: string) => t.startsWith("Renamed")).length;
it("plan refused by the cache while changing, then taken back", async () => {
  const h: any = new MemoryHost(); const a = make(60, (i) => `Game ${i}`);
  await new Publisher(h, storeOf(a, D1)).publish("gb");
  const put = h.cache.put; h.cache.put = (...x: any[]) => { if (String(x[1]).includes("publish-plan")) throw new Error("cache refused"); return put.apply(h.cache, x); };
  await runKilled(h, storeOf(make(60, (i) => `Renamed ${i}`), D2), { upsertsBeforeDeath: 2, ms: 1 }); h.cache.put = put;
  assert.ok(left(h) > 0); await settle(h, storeOf(a, D1));
  console.log("stale", left(h), "note", await h.kv.get("pubopen:v1:gb")); assert.equal(left(h), 0);
});
for (const what of ["hashes", "plan", "both"]) it("evicted " + what + " with the note standing", async () => {
  const h: any = new MemoryHost(); const a = make(100, (i) => `Game ${i}`);
  await new Publisher(h, storeOf(a, D1)).publish("gb");
  await runKilled(h, storeOf(make(100, (i) => `Renamed ${i}`), D2), { upsertsBeforeDeath: 6 });
  if (what !== "plan") await h.kv.put("pubhash:v1:gb", "blob:" + "0".repeat(64));
  if (what !== "hashes") await h.kv.put("pubplan:v1:gb", "blob:" + "0".repeat(64));
  await settle(h, storeOf(a, D1)); assert.equal(left(h), 0); assert.equal(h.storedItems(KIND_KEY).length, 100); assert.equal(await h.kv.get("pubopen:v1:gb"), null);
});
it("every kill point, upserts then deletes, across a checkpoint, then back", async () => {
  for (let n = 1; n <= 12; n++) for (const kind of ["upsertsBeforeDeath", "deletesBeforeDeath"] as const) for (const back of [D1, D3]) {
    const h: any = new MemoryHost(); const a = make(700, (i) => `Game ${i}`); const s = storeOf(a, back);
    await new Publisher(h, storeOf(a, D1)).publish("gb");
    await runKilled(h, storeOf(kind === "upsertsBeforeDeath" ? make(700, (i) => `Renamed ${i}`) : a.slice(0, 10), D2), { [kind]: n });
    await settle(h, s); assert.deepEqual(titles(h), titles({ storedItems: () => a }), `${kind} ${n} ${back}`);
  }
});
