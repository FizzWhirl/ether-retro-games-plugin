// A game whose id moved between catalogue builds keeps what its viewers filed under the old one (ADR-0112).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { RomUserStore } from "../src/intake/rom-user.ts";
import { saveStore, screenshotStore, stateStore } from "../src/intake/keepsakes.ts";
import { PlaySessionStore } from "../src/intake/play-sessions.ts";
import { CollectionStore } from "../src/intake/user-collections.ts";
import { Viewer } from "../src/intake/viewer.ts";
import { currentIds, keepFormerIds } from "../src/sources/former-ids.ts";
import { identityKey, platformId, stableId } from "../src/sources/ids.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { formerIds, type HeldGame } from "../scripts/catalogue-former-ids.ts";

const OLD = 100;
const NEW = 200;
const viewer = Viewer.signedIn("viewer-1")!;
const moved = (host: MemoryHost) => keepFormerIds(host.kv, "build-2", [[OLD, NEW]]);
const bytes = (text: string) => new TextEncoder().encode(text);

describe("a viewer's records after a game's id moved", () => {
  it("finds a save under either id, answered under the one asked, and adds versions to the same slot", async () => {
    const host = new MemoryHost();
    const store = saveStore(host, viewer);
    const first = await store.put({ romId: OLD, fileName: "a.srm", slot: "main", emulator: "x", bytes: bytes("one") });
    await moved(host);
    assert.deepEqual((await store.list(NEW)).map((save) => [save.id, save.romId]), [[first.id, NEW]]);
    assert.deepEqual((await store.list(OLD)).map((save) => [save.id, save.romId]), [[first.id, OLD]]);
    assert.deepEqual((await store.list()).map((save) => save.romId), [NEW]);
    // A device that has not synced its library still sends the old id: one slot, not two.
    const sent = await store.put({ romId: OLD, fileName: "a.srm", slot: "main", emulator: "x", bytes: bytes("two"), keep: 1 });
    assert.equal(sent.romId, OLD);
    assert.deepEqual((await store.list(NEW)).map((save) => save.id), [sent.id], "the slot keeps the one version asked");
  });

  it("finds a state, a screenshot, a rating, a play and a collection's game", async () => {
    const host = new MemoryHost();
    const states = stateStore(host, viewer);
    const shots = screenshotStore(host, viewer);
    const users = new RomUserStore(host.kv, viewer);
    const plays = new PlaySessionStore(host.kv, viewer);
    const collections = new CollectionStore(host.kv, viewer);
    const state = await states.add({ romId: OLD, platformSlug: "gba", fileName: "a.state", bytes: bytes("state") });
    await shots.put({ romId: OLD, platformSlug: "gba", fileName: "a.png", bytes: bytes("shot") });
    await users.update(OLD, { rating: 8 }, 1);
    await plays.ingest("", [{ romId: OLD, saveSlot: null, start: 1_000, end: 2_000, durationMs: 1_000 }], 3_000);
    const { record } = await collections.create({ name: "c" });
    await collections.update(record.id, { romIds: [OLD, NEW, 7] });
    await moved(host);

    assert.deepEqual((await states.records()).map((entry) => entry.romId), [NEW]);
    const again = await states.add({ romId: NEW, platformSlug: "gba", fileName: "a.state", bytes: bytes("state 2") });
    assert.equal(again.id, state.id, "replaced, not added beside");
    assert.equal((await shots.list(NEW)).length, 1);
    assert.equal((await shots.list(OLD)).length, 1);
    for (const id of [OLD, NEW]) {
      assert.equal((await users.get(id))?.rating, 8);
      assert.equal((await users.many([id])).get(id)?.rating, 8);
      assert.equal((await plays.list({ romId: id })).length, 1);
    }
    assert.equal((await users.update(NEW, { difficulty: 3 }, 5)).rating, 8, "carried into the new row");
    assert.equal((await users.get(OLD))?.difficulty, 3);
    assert.deepEqual((await collections.get(record.id))?.romIds, [NEW, 7]);
  });

  it("reads a newer build's list, and keeps the held one through a build without any", async () => {
    const host = new MemoryHost();
    await moved(host);
    await keepFormerIds(host.kv, "build-3", undefined);
    assert.equal((await currentIds(host.kv)).of(OLD), NEW);
    await keepFormerIds(host.kv, "build-4", [[OLD, 300]]);
    assert.equal((await currentIds(host.kv)).of(OLD), 300);
  });
});

describe("the ids a build publishes as former", () => {
  const part = (sha1: string, size: number) => ({ sha1, crc32: "", size });
  const game = (id: number, parts: HeldGame["parts"], slug = "psx"): HeldGame => ({ slug, id, parts });
  const only = (...ids: number[]) => (id: number) => ids.includes(id);

  it("follows a game by its largest file, not a small one many games share", () => {
    const lost = [game(1, [part("data", 600), part("silence", 5)])];
    const games = [game(2, [part("other", 700), part("silence", 5)]), game(3, [part("data", 600)])];
    assert.deepEqual(formerIds([], lost, games, only(2, 3)), [[1, 3]]);
    assert.deepEqual(formerIds([], lost, [games[0]!], only(2)), [], "its file is gone");
  });

  it("goes with the file itself when its accepted copies are now other games", () => {
    const lost = [game(1, [{ ...part("own", 600), altSha1: ["another"] }])];
    const games = [game(2, [part("another", 600)]), game(3, [part("own", 600)])];
    assert.deepEqual(formerIds([], lost, games, only(2, 3)), [[1, 3]]);
  });

  it("prefers the game sharing the most files, then the same platform", () => {
    const lost = [game(1, [part("a", 9), part("b", 3)], "gb")];
    assert.deepEqual(formerIds([], lost, [game(2, [part("a", 9)], "gb"), game(3, [part("a", 9), part("b", 3)], "gbc")], only(2, 3)), [[1, 3]]);
    assert.deepEqual(formerIds([], lost, [game(2, [part("a", 9)], "gbc"), game(3, [part("a", 9)], "gb")], only(2, 3)), [[1, 3]]);
  });

  it("carries earlier pairs on to where the game went, and drops an id that came back", () => {
    const lost = [game(2, [part("a", 9)])];
    assert.deepEqual(formerIds([[1, 2], [5, 6], [7, 6]], lost, [game(3, [part("a", 9)])], only(3, 6, 7)), [[1, 3], [2, 3], [5, 6]]);
  });
});

// Every save, rating and device holds these: a change here moves every game (ADR-0112).
describe("ids that may not change within a major version", () => {
  it("are what they were", () => {
    assert.equal(identityKey("Pokémon - Édition Rouge (France) (Rev 1)"), "pokemon edition rouge france rev 1");
    assert.equal(platformId("gba"), 1604803676);
    assert.equal(stableId("gba", "Example Quest (USA)"), 1123853433);
  });
});
