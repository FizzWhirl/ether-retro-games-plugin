// Play sessions and "now playing", as Argosy uses them.
//
// Argosy uploads each finished play to `POST /api/play-sessions` and stamps the row with the id the
// server answers, so it never travels again; it pulls every other device's sessions back with
// `GET /api/play-sessions?device_id=…&start_after=…` to total play time across devices; and while a
// game runs it heartbeats `POST /api/activity/heartbeat`, clearing it on exit. The shapes and rules are
// RomM's (`backend/endpoints/play_sessions.py`, `handler/play_session_handler.py`,
// `endpoints/activity.py`, `handler/activity_handler.py`, read at `f3ea3e498`, 2026-11-25).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Game } from "../src/catalogue.ts";
import { configure } from "../src/plugin.ts";
import { dispatch, SIGNED_IN } from "./signed-in.ts";
import { DeviceStore, LAST_SEEN_DEBOUNCE_MS } from "../src/intake/devices.ts";
import { ACTIVITY_TTL_MS, ActivityStore, MAX_SESSIONS_PER_DEVICE, PlaySessionStore } from "../src/intake/play-sessions.ts";
import { InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { bodyOf } from "./body.ts";

function game(id: number, title: string, platformSlug = "gba"): Game {
  return { id, platformSlug, title, fsName: `${title}.gba`, region: "USA", revision: "", parts: [] };
}

async function setup(): Promise<{ host: MemoryHost; deviceId: string }> {
  const host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue([game(7, "Golden Sun (USA)"), game(8, "Advance Wars (USA)")]) });
  const registered = await dispatch({ method: "POST", path: "/api/devices", body: { name: "Retroid", platform: "android", client: "argosy" } });
  return { host, deviceId: bodyOf(registered).id as string };
}

const entry = (romId: number | null, start: string, end: string, durationMs = 60_000) => ({
  rom_id: romId,
  start_time: start,
  end_time: end,
  duration_ms: durationMs,
});

describe("POST /api/play-sessions", () => {
  it("records each session and answers its id, and the same session again as a duplicate", async () => {
    const { deviceId } = await setup();
    const sessions = [entry(7, "2026-11-20T08:00:00Z", "2026-11-20T08:30:00Z"), entry(8, "2026-11-20T09:00:00Z", "2026-11-20T09:10:00Z")];
    const first = await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: deviceId, sessions } });
    assert.equal(first.status, 201);
    const created = bodyOf(first);
    assert.equal(created.created_count, 2);
    assert.equal(created.skipped_count, 0);
    assert.deepEqual(created.results.map((r: { status: string }) => r.status), ["created", "created"]);
    assert.ok(created.results.every((r: { id: number }) => Number.isSafeInteger(r.id) && r.id > 0));

    // Argosy resends a row whose stamp was lost: RomM's key is (device, rom, start), so it is a duplicate.
    const again = bodyOf(await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: deviceId, sessions: [sessions[0]] } }));
    assert.equal(again.created_count, 0);
    assert.equal(again.skipped_count, 1);
    assert.equal(again.results[0].status, "duplicate");
  });

  it("reads Java's nanosecond times, with a zone or an offset", async () => {
    const { deviceId } = await setup();
    const sessions = [entry(7, "2026-11-20T08:00:00.123456789Z", "2026-11-20T21:30:00.987654321+13:00")];
    const answer = bodyOf(await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: deviceId, sessions } }));
    assert.deepEqual(answer.results.map((r: { status: string }) => r.status), ["created"]);
  });

  it("counts a repeat inside one batch as a duplicate", async () => {
    const { deviceId } = await setup();
    const one = entry(7, "2026-11-20T08:00:00Z", "2026-11-20T08:30:00Z");
    const answer = bodyOf(await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: deviceId, sessions: [one, one] } }));
    assert.deepEqual(answer.results.map((r: { status: string }) => r.status), ["created", "duplicate"]);
  });

  it("refuses an empty batch, one over 100, and a session that ends before it starts", async () => {
    const { deviceId } = await setup();
    assert.equal((await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: deviceId, sessions: [] } })).status, 400);
    const many = Array.from({ length: 101 }, (_, i) => entry(7, `2026-11-20T08:${String(i % 60).padStart(2, "0")}:00Z`, "2026-11-20T10:00:00Z"));
    assert.equal((await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: deviceId, sessions: many } })).status, 400);
    const backwards = entry(7, "2026-11-20T09:00:00Z", "2026-11-20T08:00:00Z");
    assert.equal((await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: deviceId, sessions: [backwards] } })).status, 422);
  });

  it("refuses one session ending too far in the future, and keeps the rest", async () => {
    const { deviceId } = await setup();
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const answer = bodyOf(
      await dispatch({
        method: "POST",
        path: "/api/play-sessions",
        body: { device_id: deviceId, sessions: [entry(7, "2026-11-20T08:00:00Z", future), entry(7, "2026-11-20T07:00:00Z", "2026-11-20T07:30:00Z")] },
      }),
    );
    assert.equal(answer.results[0].status, "error");
    assert.match(answer.results[0].detail, /future/);
    assert.equal(answer.results[1].status, "created");
  });

  it("keeps a session for a game it does not know, without the game, as RomM does", async () => {
    const { deviceId } = await setup();
    await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: deviceId, sessions: [entry(999, "2026-11-20T08:00:00Z", "2026-11-20T08:30:00Z")] } });
    const listed = bodyOf(await dispatch({ method: "GET", path: "/api/play-sessions", query: { device_id: deviceId } }));
    assert.equal(listed.length, 1);
    assert.equal(listed[0].rom_id, null);
  });
});

describe("GET /api/play-sessions", () => {
  it("answers RomM's session shape, newest first, filtered by device, rom and start time", async () => {
    const { deviceId } = await setup();
    const other = bodyOf(await dispatch({ method: "POST", path: "/api/devices", body: { name: "Odin", platform: "android", client: "argosy" } })).id as string;
    await dispatch({
      method: "POST",
      path: "/api/play-sessions",
      body: {
        device_id: deviceId,
        sessions: [entry(7, "2026-11-19T08:00:00Z", "2026-11-19T08:30:00Z"), entry(8, "2026-11-20T09:00:00Z", "2026-11-20T09:10:00Z", 540_000)],
      },
    });
    await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: other, sessions: [entry(7, "2026-11-20T10:00:00Z", "2026-11-20T10:05:00Z")] } });

    const mine = bodyOf(await dispatch({ method: "GET", path: "/api/play-sessions", query: { device_id: deviceId } }));
    assert.deepEqual(mine.map((s: { rom_id: number }) => s.rom_id), [8, 7], "newest first");
    const first = mine[0];
    assert.equal(first.device_id, deviceId);
    assert.equal(first.duration_ms, 540_000);
    assert.equal(first.save_slot, null);
    assert.equal(first.user_id, 1);
    for (const field of ["start_time", "end_time", "created_at", "updated_at"]) assert.equal(typeof first[field], "string", field);
    assert.equal(Date.parse(first.start_time), Date.parse("2026-11-20T09:00:00Z"));

    const since = bodyOf(await dispatch({ method: "GET", path: "/api/play-sessions", query: { device_id: deviceId, start_after: "2026-11-20T00:00:00Z" } }));
    assert.deepEqual(since.map((s: { rom_id: number }) => s.rom_id), [8]);
    const byRom = bodyOf(await dispatch({ method: "GET", path: "/api/play-sessions", query: { rom_id: "7" } }));
    assert.equal(byRom.length, 2, "both devices' sessions of the game");
    const all = bodyOf(await dispatch({ method: "GET", path: "/api/play-sessions" }));
    assert.equal(all.length, 3);
    assert.deepEqual(all.map((s: { start_time: string }) => Date.parse(s.start_time)), [...all.map((s: { start_time: string }) => Date.parse(s.start_time))].sort((a, b) => b - a));
  });

  it("pages by limit and offset, and ignores limit when a time filter is set", async () => {
    const { deviceId } = await setup();
    const sessions = Array.from({ length: 5 }, (_, i) => entry(7, `2026-11-20T0${i}:00:00Z`, `2026-11-20T0${i}:30:00Z`));
    await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: deviceId, sessions } });
    const page = bodyOf(await dispatch({ method: "GET", path: "/api/play-sessions", query: { limit: "2", offset: "1" } }));
    assert.deepEqual(page.map((s: { start_time: string }) => new Date(s.start_time).getUTCHours()), [3, 2]);
    const timed = bodyOf(await dispatch({ method: "GET", path: "/api/play-sessions", query: { limit: "2", start_after: "2026-11-20T00:00:00Z" } }));
    assert.equal(timed.length, 5);
  });
});

describe("DELETE /api/play-sessions/{id}", () => {
  it("removes one session, and answers 404 for one it does not hold", async () => {
    const { deviceId } = await setup();
    const created = bodyOf(await dispatch({ method: "POST", path: "/api/play-sessions", body: { device_id: deviceId, sessions: [entry(7, "2026-11-20T08:00:00Z", "2026-11-20T08:30:00Z")] } }));
    const id = created.results[0].id as number;
    assert.equal((await dispatch({ method: "DELETE", path: `/api/play-sessions/${id}` })).status, 204);
    assert.equal(bodyOf(await dispatch({ method: "GET", path: "/api/play-sessions" })).length, 0);
    assert.equal((await dispatch({ method: "DELETE", path: `/api/play-sessions/${id}` })).status, 404);
  });
});

describe("the play-session store", () => {
  it("keeps the newest sessions of a device when it holds more than its cap", async () => {
    const store = new PlaySessionStore(new MemoryHost().kv, SIGNED_IN);
    const base = Date.parse("2020-01-01T00:00:00Z");
    const batch = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({ romId: 7, saveSlot: null, start: base + (from + i) * 60_000, end: base + (from + i) * 60_000 + 30_000, durationMs: 30_000 }));
    for (let from = 0; from < MAX_SESSIONS_PER_DEVICE + 50; from += 100) await store.ingest("dev", batch(from, 100), Date.now());
    const kept = await store.list({});
    assert.equal(kept.length, MAX_SESSIONS_PER_DEVICE);
    assert.equal(kept.slice(-1)[0]!.start, base + 100 * 60_000, "the oldest are the ones dropped");
  });
});

describe("now playing", () => {
  it("records a heartbeat as RomM's activity entry, and keeps its start across heartbeats", async () => {
    const { deviceId } = await setup();
    const first = await dispatch({ method: "POST", path: "/api/activity/heartbeat", body: { rom_id: 7, device_id: deviceId } });
    assert.equal(first.status, 200);
    const entryBody = bodyOf(first);
    assert.equal(entryBody.rom_id, 7);
    assert.equal(entryBody.rom_name, "Golden Sun (USA)");
    assert.equal(entryBody.platform_slug, "gba");
    assert.equal(typeof entryBody.platform_name, "string");
    assert.equal(entryBody.device_id, deviceId);
    assert.equal(entryBody.device_type, "argosy");
    assert.equal(entryBody.username, "ether");

    const second = bodyOf(await dispatch({ method: "POST", path: "/api/activity/heartbeat", body: { rom_id: 7, device_id: deviceId } }));
    assert.equal(second.started_at, entryBody.started_at);

    const active = bodyOf(await dispatch({ method: "GET", path: "/api/activity" }));
    assert.deepEqual(active.map((e: { rom_id: number }) => e.rom_id), [7]);
    assert.equal(bodyOf(await dispatch({ method: "GET", path: "/api/activity/rom/7" })).length, 1);
    assert.equal(bodyOf(await dispatch({ method: "GET", path: "/api/activity/rom/8" })).length, 0);
  });

  it("answers the 404 Argosy re-registers on for an unknown device, and a 404 for an unknown game", async () => {
    const { deviceId } = await setup();
    const unknownDevice = await dispatch({ method: "POST", path: "/api/activity/heartbeat", body: { rom_id: 7, device_id: "nope" } });
    assert.equal(unknownDevice.status, 404);
    // Argosy's `RomMActivityReporter` matches this wording to decide to register the device again.
    assert.match(bodyOf(unknownDevice).detail, /^Device .* not found for this user$/);
    assert.equal((await dispatch({ method: "POST", path: "/api/activity/heartbeat", body: { rom_id: 999, device_id: deviceId } })).status, 404);
    assert.equal((await dispatch({ method: "POST", path: "/api/activity/heartbeat", body: { device_id: deviceId } })).status, 422);
  });

  it("is cleared at once by a DELETE, and on its own 90 seconds after the last heartbeat", async () => {
    const { host, deviceId } = await setup();
    await dispatch({ method: "POST", path: "/api/activity/heartbeat", body: { rom_id: 7, device_id: deviceId } });
    assert.equal((await dispatch({ method: "DELETE", path: "/api/activity/heartbeat", query: { device_id: deviceId } })).status, 204);
    assert.equal(bodyOf(await dispatch({ method: "GET", path: "/api/activity" })).length, 0);

    const store = new ActivityStore(host.kv, SIGNED_IN);
    const now = Date.now();
    await store.beat({ deviceId, romId: 7, deviceType: "argosy", viewerName: "" }, now);
    assert.equal((await store.active(now + ACTIVITY_TTL_MS - 1)).length, 1);
    assert.equal((await store.active(now + ACTIVITY_TTL_MS + 1)).length, 0, "expired");
  });
});

describe("a device's last_seen", () => {
  it("moves on a session upload and a heartbeat, at most once in ten minutes", async () => {
    const { host, deviceId } = await setup();
    const devices = new DeviceStore(host.kv, SIGNED_IN);
    const registered = (await devices.get(deviceId))!.lastSeen;
    assert.ok(registered !== "", "registering is being seen");

    const later = new Date(Date.parse(registered) + LAST_SEEN_DEBOUNCE_MS + 1_000);
    assert.ok(await devices.seen(deviceId, later));
    assert.equal((await devices.get(deviceId))!.lastSeen, later.toISOString());
    await devices.seen(deviceId, new Date(later.getTime() + 60_000));
    assert.equal((await devices.get(deviceId))!.lastSeen, later.toISOString(), "debounced");
    assert.equal(await devices.seen("nope"), null);

    const listed = bodyOf(await dispatch({ method: "GET", path: `/api/devices/${deviceId}` }));
    assert.equal(listed.last_seen, later.toISOString());
  });
});
