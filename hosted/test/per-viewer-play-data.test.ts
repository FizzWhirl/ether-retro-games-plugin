// A game's rating and status, play sessions, "now playing" and gallery screenshots belong to the
// Viewer whose request stored them (ADR-0085, as amended).
//
// Two people signed in to one install are two viewers (`X-Ether-Viewer`). Each sees only their own:
// another viewer's id answers RomM's not-found, and a request with no viewer is refused. The one
// exception is RomM's own: `GET /api/activity` lists who is playing what across every user, each
// entry under that user's own id and name (`endpoints/activity.py`, `get_all_activity`).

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

function setup(): MemoryHost {
  const host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  return host;
}

async function as(
  viewer: number | null,
  method: string,
  path: string,
  extra: { body?: unknown; bodyBase64?: string; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(extra.headers ?? {}) };
  if (extra.body !== undefined) headers["Content-Type"] = "application/json";
  if (viewer !== null) {
    headers["X-Ether-Viewer"] = String(viewer);
    headers["X-Ether-Viewer-Name"] = viewer === ALICE ? "alice" : "bob";
  }
  return dispatch({
    method,
    ...adapterRequest(path),
    headers,
    ...(extra.body === undefined ? {} : { body: JSON.stringify(extra.body) }),
    ...(extra.bodyBase64 === undefined ? {} : { bodyBase64: extra.bodyBase64 }),
  });
}

type RomUser = { rating: number; status: string | null; last_played: string | null; now_playing: boolean; user_id: number };

async function romUserOf(viewer: number): Promise<RomUser> {
  return (bodyOf(await as(viewer, "GET", `/api/roms/${GAME.id}`)) as { rom_user: RomUser }).rom_user;
}

async function listedRomUserOf(viewer: number): Promise<RomUser> {
  const page = bodyOf(await as(viewer, "GET", "/api/roms?limit=100")) as { items: Array<{ id: number; rom_user: RomUser }> };
  return page.items.find((item) => item.id === GAME.id)!.rom_user;
}

async function registerDevice(viewer: number, name: string): Promise<string> {
  const response = await as(viewer, "POST", "/api/devices", { body: { name, platform: "android", client: "argosy" } });
  return (bodyOf(response) as { device_id: string }).device_id;
}

const play = (start: string, end: string) => ({ rom_id: GAME.id, start_time: start, end_time: end, duration_ms: 60_000 });

describe("a game's rating and status are the viewer's own", () => {
  it("another viewer sees the game untouched, in the detail and the list, and sets their own", async () => {
    setup();
    const put = await as(ALICE, "PUT", `/api/roms/${GAME.id}/props`, { body: { rating: 8, status: "finished" } });
    assert.equal(put.status, 200, JSON.stringify(bodyOf(put)));
    assert.equal((bodyOf(put) as RomUser).user_id, ALICE);

    assert.equal((await romUserOf(BOB)).rating, 0);
    assert.equal((await romUserOf(BOB)).status, null);
    assert.equal((await listedRomUserOf(BOB)).rating, 0);

    await as(BOB, "PUT", `/api/roms/${GAME.id}/props`, { body: { rating: 3 } });
    assert.equal((await romUserOf(ALICE)).rating, 8, "Bob's rating leaves Alice's");
    assert.equal((await romUserOf(ALICE)).status, "finished");
    assert.equal((await listedRomUserOf(ALICE)).rating, 8);
    assert.equal((await romUserOf(BOB)).rating, 3);
  });

  it("a props write with no viewer is refused", async () => {
    setup();
    assert.equal((await as(null, "PUT", `/api/roms/${GAME.id}/props`, { body: { rating: 8 } })).status, 401);
  });
});

describe("play sessions are the viewer's own", () => {
  it("another viewer neither lists nor deletes them, and only the player's game moves", async () => {
    setup();
    const device = await registerDevice(ALICE, "Alice's Retroid");
    const ingested = await as(ALICE, "POST", "/api/play-sessions", {
      body: { device_id: device, sessions: [play("2026-12-01T08:00:00Z", "2026-12-01T08:30:00Z")] },
    });
    assert.equal(ingested.status, 201, JSON.stringify(bodyOf(ingested)));
    const id = (bodyOf(ingested) as { results: Array<{ id: number }> }).results[0]!.id;

    const alices = bodyOf(await as(ALICE, "GET", "/api/play-sessions")) as Array<{ id: number; user_id: number }>;
    assert.deepEqual(alices.map((session) => [session.id, session.user_id]), [[id, ALICE]]);
    assert.deepEqual(bodyOf(await as(BOB, "GET", "/api/play-sessions")), []);
    assert.deepEqual(bodyOf(await as(BOB, "GET", `/api/play-sessions?device_id=${encodeURIComponent(device)}`)), []);
    assert.equal((await as(BOB, "DELETE", `/api/play-sessions/${id}`)).status, 404);

    // The play moved Alice's game, not Bob's.
    assert.equal((await romUserOf(ALICE)).now_playing, true);
    assert.equal((await romUserOf(BOB)).now_playing, false);
    assert.equal((await romUserOf(BOB)).last_played, null);

    assert.equal((await as(ALICE, "DELETE", `/api/play-sessions/${id}`)).status, 204);
  });

  it("two viewers' plays of one game at one time, on no device, are two sessions", async () => {
    setup();
    const one = play("2026-12-01T08:00:00Z", "2026-12-01T08:30:00Z");
    const alices = bodyOf(await as(ALICE, "POST", "/api/play-sessions", { body: { device_id: "", sessions: [one] } })) as { created_count: number; results: Array<{ id: number }> };
    const bobs = bodyOf(await as(BOB, "POST", "/api/play-sessions", { body: { device_id: "", sessions: [one] } })) as { created_count: number; results: Array<{ id: number }> };
    assert.equal(alices.created_count, 1);
    assert.equal(bobs.created_count, 1, "Bob's play is not a duplicate of Alice's");
    assert.notEqual(bobs.results[0]!.id, alices.results[0]!.id);
  });

  it("a request with no viewer is refused", async () => {
    setup();
    assert.equal((await as(null, "GET", "/api/play-sessions")).status, 401);
    assert.equal((await as(null, "POST", "/api/play-sessions", { body: { device_id: "", sessions: [play("2026-12-01T08:00:00Z", "2026-12-01T08:30:00Z")] } })).status, 401);
    assert.equal((await as(null, "POST", "/api/activity/heartbeat", { body: { rom_id: GAME.id, device_id: "x" } })).status, 401);
    assert.equal((await as(null, "GET", "/api/activity")).status, 401);
  });
});

describe("a state upload moves the uploader's last played only", () => {
  it("leaves another viewer's game untouched", async () => {
    setup();
    const uploaded = await as(ALICE, "POST", `/api/states?rom_id=${GAME.id}&emulator=snes9x`, form("stateFile", "game.state", utf8Encode("state"), "application/octet-stream"));
    assert.equal(uploaded.status, 200, JSON.stringify(bodyOf(uploaded)));
    assert.notEqual((await romUserOf(ALICE)).last_played, null);
    assert.equal((await romUserOf(BOB)).last_played, null);
  });
});

describe("now playing is filed under its player, and shown to everyone as RomM does", () => {
  it("lists each player under their own id and name, and only the player clears it", async () => {
    setup();
    const device = await registerDevice(ALICE, "Alice's Retroid");
    const beat = await as(ALICE, "POST", "/api/activity/heartbeat", { body: { rom_id: GAME.id, device_id: device } });
    assert.equal(beat.status, 200, JSON.stringify(bodyOf(beat)));

    const seen = bodyOf(await as(BOB, "GET", "/api/activity")) as Array<{ user_id: number; username: string; device_id: string }>;
    assert.deepEqual(seen.map((entry) => [entry.user_id, entry.username, entry.device_id]), [[ALICE, "alice", device]]);

    // Bob cannot heartbeat on, or clear, Alice's device.
    assert.equal((await as(BOB, "POST", "/api/activity/heartbeat", { body: { rom_id: GAME.id, device_id: device } })).status, 404);
    await as(BOB, "DELETE", `/api/activity/heartbeat?device_id=${encodeURIComponent(device)}`);
    assert.equal((bodyOf(await as(ALICE, "GET", `/api/activity/rom/${GAME.id}`)) as unknown[]).length, 1);

    assert.equal((await as(ALICE, "DELETE", `/api/activity/heartbeat?device_id=${encodeURIComponent(device)}`)).status, 204);
    assert.deepEqual(bodyOf(await as(BOB, "GET", "/api/activity")), []);
  });
});

describe("gallery screenshots are the viewer's own", () => {
  it("another viewer neither sees, reads, downloads nor deletes them, and has their own of the same name", async () => {
    setup();
    const uploaded = await as(ALICE, "POST", `/api/screenshots?rom_id=${GAME.id}`, form("screenshotFile", "shot.png", utf8Encode("alice png"), "image/png"));
    assert.equal(uploaded.status, 200, JSON.stringify(bodyOf(uploaded)));
    const shot = bodyOf(uploaded) as { id: number; user_id: number };
    assert.equal(shot.user_id, ALICE);

    const bobsDetail = bodyOf(await as(BOB, "GET", `/api/roms/${GAME.id}`)) as { user_screenshots: unknown[]; all_user_screenshots: unknown[] };
    assert.deepEqual(bobsDetail.user_screenshots, []);
    assert.deepEqual(bobsDetail.all_user_screenshots, []);
    assert.equal((await as(BOB, "GET", `/api/screenshots/${shot.id}`)).status, 404);
    assert.equal((await as(BOB, "GET", `/api/screenshots/${shot.id}/content`)).status, 404);
    assert.equal((await as(BOB, "DELETE", `/api/screenshots/${shot.id}`)).status, 404);

    const bobs = bodyOf(await as(BOB, "POST", `/api/screenshots?rom_id=${GAME.id}`, form("screenshotFile", "shot.png", utf8Encode("bob png"), "image/png"))) as { id: number };
    assert.notEqual(bobs.id, shot.id, "ids are one namespace across viewers");
    const alicesDetail = bodyOf(await as(ALICE, "GET", `/api/roms/${GAME.id}`)) as { user_screenshots: Array<{ id: number; file_size_bytes: number }> };
    assert.deepEqual(alicesDetail.user_screenshots.map((entry) => [entry.id, entry.file_size_bytes]), [[shot.id, "alice png".length]]);
  });

  it("a request with no viewer is refused", async () => {
    setup();
    assert.equal((await as(null, "POST", `/api/screenshots?rom_id=${GAME.id}`, form("screenshotFile", "shot.png", utf8Encode("png"), "image/png"))).status, 401);
    assert.equal((await as(null, "GET", "/api/screenshots/1")).status, 401);
  });
});

/** One multipart file part, as OkHttp frames it. */
function form(part: string, fileName: string, bytes: Uint8Array, type: string): { bodyBase64: string; headers: Record<string, string> } {
  const boundary = "9c1d6e2a-4b3f-4e8d-a7c5-1f0b2e3d4c5a";
  const head = utf8Encode(`--${boundary}\r\nContent-Disposition: form-data; name="${part}"; filename="${fileName}"\r\nContent-Type: ${type}\r\n\r\n`);
  const tail = utf8Encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + bytes.length + tail.length);
  body.set(head);
  body.set(bytes, head.length);
  body.set(tail, head.length + bytes.length);
  return { bodyBase64: base64Encode(body), headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` } };
}
