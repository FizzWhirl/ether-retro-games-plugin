// The user's own data for a game (RomM's `rom_user`), as Argosy uses it.
//
// Argosy writes one field at a time with `PUT /api/roms/{id}/props` and applies the `rom_user` every
// game carries on each library sync and detail read. A finished play moves the game's last played,
// "now playing" and status. The rules are RomM's (`endpoints/roms/__init__.py` `update_rom_user`,
// `handler/play_session_handler.py` `_apply_play_to_rom_user`, read at `f3ea3e498`).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Game } from "../src/catalogue.ts";
import { configure } from "../src/plugin.ts";
import { dispatch } from "./signed-in.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";

function game(id: number, title: string): Game {
  return { id, platformSlug: "gba", title, fsName: `${title}.gba`, region: "USA", revision: "", parts: [] };
}

function setup(): MemoryHost {
  const host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue([game(7, "Golden Sun (USA)"), game(8, "Advance Wars (USA)")]) });
  return host;
}

const props = (id: number, body: unknown, query = "") => dispatch({ method: "PUT", path: `/api/roms/${id}/props${query}`, body });
const detail = async (id: number) => bodyOf(await dispatch({ method: "GET", path: `/api/roms/${id}` })).rom_user;

describe("rom_user on a game", () => {
  it("is RomM's empty row for a game nobody touched, in the list and the detail", async () => {
    setup();
    const listed = bodyOf(await dispatch({ method: "GET", path: "/api/roms?limit=10" })).items;
    for (const row of [listed[0].rom_user, await detail(7)]) {
      assert.equal(row.id, -1);
      assert.equal(row.rating, 0);
      assert.equal(row.status, null);
      assert.equal(row.last_played, null);
      assert.equal(row.now_playing, false);
      assert.equal(row.backlogged, false);
      assert.equal(row.is_main_sibling, false);
    }
  });

  it("carries what was written, on that game only", async () => {
    setup();
    assert.equal((await props(7, { rating: 8 })).status, 200);
    const listed = bodyOf(await dispatch({ method: "GET", path: "/api/roms?limit=10" })).items as Array<{ id: number; rom_user: { rating: number } }>;
    assert.equal(listed.find((item) => item.id === 7)!.rom_user.rating, 8);
    assert.equal(listed.find((item) => item.id === 8)!.rom_user.rating, 0);
  });
});

describe("PUT /api/roms/{id}/props", () => {
  it("changes only the fields sent, as Argosy sends one at a time", async () => {
    setup();
    await props(7, { rating: 8 });
    await props(7, { difficulty: 3 });
    await props(7, { completion: 40 });
    const answer = bodyOf(await props(7, { status: "finished" }));
    assert.equal(answer.rom_id, 7);
    assert.equal(answer.rating, 8);
    assert.equal(answer.difficulty, 3);
    assert.equal(answer.completion, 40);
    assert.equal(answer.status, "finished");
    assert.deepEqual(await detail(7), answer);
  });

  it("clears the status on an explicit null, and leaves it on a body without one", async () => {
    setup();
    await props(7, { status: "retired" });
    await props(7, {});
    assert.equal((await detail(7)).status, "retired");
    await props(7, { status: null });
    assert.equal((await detail(7)).status, null);
  });

  it("sets and clears the last played time by query flag, not both at once", async () => {
    setup();
    const set = bodyOf(await props(7, {}, "?update_last_played=true"));
    assert.ok(Math.abs(Date.parse(set.last_played) - Date.now()) < 5_000);
    assert.equal(bodyOf(await props(7, {}, "?remove_last_played=true")).last_played, null);
    assert.equal((await props(7, {}, "?update_last_played=true&remove_last_played=true")).status, 400);
  });

  it("keeps pinned_media in order without repeats, and a null restores the default", async () => {
    setup();
    const set = bodyOf(await props(7, { pinned_media: ["file:12", "artwork:cover", "file:12"] }));
    assert.deepEqual(set.pinned_media, ["file:12", "artwork:cover"]);
    await props(7, { rating: 4 });
    assert.deepEqual((await detail(7)).pinned_media, ["file:12", "artwork:cover"], "a write that leaves it out keeps it");
    assert.equal((await props(7, { pinned_media: ["cover"] })).status, 422, "a key must name its kind of media");
    assert.equal((await props(7, { pinned_media: Array.from({ length: 101 }, (_, i) => `file:${i}`) })).status, 422);
    assert.equal(bodyOf(await props(7, { pinned_media: null })).pinned_media, null);
  });

  it("refuses values out of RomM's ranges, an unknown status, and an unknown game", async () => {
    setup();
    assert.equal((await props(7, { rating: 11 })).status, 422);
    assert.equal((await props(7, { completion: 101 })).status, 422);
    assert.equal((await props(7, { status: "beaten" })).status, 422);
    assert.equal((await props(7, { backlogged: "yes" })).status, 422);
    assert.equal((await props(99, { rating: 5 })).status, 404);
    assert.equal((await detail(7)).rating, 0, "a refused write changes nothing");
  });
});

describe("a finished play", () => {
  const upload = async (sessions: unknown[]) => {
    const registered = bodyOf(await dispatch({ method: "POST", path: "/api/devices", body: { name: "Retroid", platform: "android", client: "argosy" } }));
    return dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: registered.id, sessions } });
  };
  const session = (romId: number, start: string, end: string) => ({ rom_id: romId, start_time: start, end_time: end, duration_ms: 60_000 });

  it("becomes the game's last played, marks it now playing and starts an unset status", async () => {
    setup();
    await upload([session(7, "2026-11-20T08:00:00Z", "2026-11-20T08:30:00Z"), session(7, "2026-11-20T09:00:00Z", "2026-11-20T09:45:00Z")]);
    const row = await detail(7);
    assert.equal(row.last_played, "2026-11-20T09:45:00.000Z", "the newest play of the batch");
    assert.equal(row.now_playing, true);
    assert.equal(row.status, "incomplete");
    assert.equal((await detail(8)).last_played, null, "a game not played is untouched");
  });

  it("puts a finished game back to incomplete, and leaves a status set on purpose", async () => {
    setup();
    await props(7, { status: "finished" });
    await props(8, { status: "completed_100" });
    await upload([session(7, "2026-11-20T08:00:00Z", "2026-11-20T08:30:00Z"), session(8, "2026-11-20T08:00:00Z", "2026-11-20T08:30:00Z")]);
    assert.equal((await detail(7)).status, "incomplete");
    assert.equal((await detail(8)).status, "completed_100");
  });

  it("changes nothing when older than the last play recorded", async () => {
    setup();
    await upload([session(7, "2026-11-20T09:00:00Z", "2026-11-20T09:30:00Z")]);
    await props(7, { status: "retired", now_playing: false });
    await upload([session(7, "2026-11-19T09:00:00Z", "2026-11-19T09:30:00Z")]);
    const row = await detail(7);
    assert.equal(row.last_played, "2026-11-20T09:30:00.000Z");
    assert.equal(row.now_playing, false);
    assert.equal(row.status, "retired");
  });
});
