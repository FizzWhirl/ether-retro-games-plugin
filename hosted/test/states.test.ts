// Save states, as Argosy's `StateCacheManager` uploads, lists, downloads and deletes them.
//
// An upload is a Retrofit `@Multipart` call with a `stateFile` part and an optional `screenshotFile`
// part named after the state, `rom_id` and `emulator` in the query; a replacement is `PUT
// /api/states/{id}` with the same parts. The answer decodes as `RomMState`, and Argosy downloads the
// state and its thumbnail from their `download_path`s. The rules are RomM's (`endpoints/states.py`,
// `handler/asset_store.py`, read at `f3ea3e498`).

import { swept } from "./swept.ts";
import { saveStore, stateStore } from "../src/intake/keepsakes.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { configure } from "../src/plugin.ts";
import { dispatch, SIGNED_IN, signedInAs } from "./signed-in.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { STATE_BUDGET_BYTES } from "../src/intake/states.ts";
import { base64Encode, utf8Encode } from "../src/sources/bytes.ts";
import { bodyOf } from "./body.ts";
import { contentOf } from "./kept-content.ts";

const BOUNDARY = "9c1d6e2a-4b3f-4e8d-a7c5-1f0b2e3d4c5a";
const GAME = FIXTURE_GAMES[0]!;
const OTHER = FIXTURE_GAMES.find((game) => game.platformSlug !== GAME.platformSlug) ?? FIXTURE_GAMES[1]!;

/** OkHttp's framing of a multipart body, one part per entry. */
function multipart(parts: Array<{ name: string; fileName: string; bytes: Uint8Array; type: string }>) {
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
    chunks.push(
      utf8Encode(
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${part.fileName}"\r\n` +
          `Content-Type: ${part.type}\r\nContent-Length: ${part.bytes.length}\r\n\r\n`,
      ),
      part.bytes,
      utf8Encode("\r\n"),
    );
  }
  chunks.push(utf8Encode(`--${BOUNDARY}--\r\n`));
  const body = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  const contentType = `multipart/form-data; boundary=${BOUNDARY}`;
  return { headers: { "Content-Type": contentType }, bodyBase64: base64Encode(body), contentType };
}

/** Bytes that break a text decoder: NULs, CRLFs, high bytes and a fake delimiter. */
function bytes(length: number, seed = 1): Uint8Array {
  const out = new Uint8Array(length);
  let state = seed >>> 0 || 1;
  for (let i = 0; i < length; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    out[i] = state & 0xff;
  }
  if (length > 200) out.set(utf8Encode(`\r\n--${BOUNDARY.slice(0, 8)}\r\n`), 100);
  return out;
}

function setup(): MemoryHost {
  const host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  return host;
}

function upload(romId: number, fileName: string, state: Uint8Array, options: { shot?: Uint8Array; query?: string } = {}) {
  const parts = [{ name: "stateFile", fileName, bytes: state, type: "application/octet-stream" }];
  if (options.shot) parts.push({ name: "screenshotFile", fileName: `${fileName}.png`, bytes: options.shot, type: "image/png" });
  return dispatch({ method: "POST", path: `/api/states?rom_id=${romId}&emulator=snes9x${options.query ?? ""}`, ...multipart(parts) });
}

function replace(id: number, parts: { state?: Uint8Array; shot?: Uint8Array }, query = "") {
  const list = [];
  if (parts.state) list.push({ name: "stateFile", fileName: "anything.state", bytes: parts.state, type: "application/octet-stream" });
  if (parts.shot) list.push({ name: "screenshotFile", fileName: "thumb.png", bytes: parts.shot, type: "image/png" });
  return dispatch({ method: "PUT", path: `/api/states/${id}${query}`, ...multipart(list) });
}

async function served(host: MemoryHost, path: string): Promise<Uint8Array> {
  const response = await dispatch({ method: "GET", path });
  assert.equal(response.status, 200, path);
  assert.ok(response.blob, "the bytes are a blob Ether serves");
  assert.match(response.blob!.ref, /^durable:[0-9a-f]{64}$/, "the durable ref, served by Ether from disk");
  assert.equal(response.blob!.libraryKey, undefined);
  return new Uint8Array(await host.cache.open(response.blob!.ref));
}

describe("POST /api/states", () => {
  it("stores the exact bytes and answers every key of RomM's StateSchema, as RomMState decodes it", async () => {
    const host = setup();
    const state = bytes(40_000);
    const response = await upload(GAME.id, "Chrono Trigger (USA).state1", state);
    const body = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(body));
    for (const key of [
      "id", "rom_id", "user_id", "file_name", "file_name_no_tags", "file_name_no_ext", "file_extension", "file_path",
      "file_size_bytes", "full_path", "download_path", "missing_from_fs", "created_at", "updated_at", "is_favorite",
      "labels", "channel_id", "content_hash", "emulator", "core", "is_public", "screenshot", "origin_device_id",
    ]) {
      assert.ok(key in body, `${key} missing`);
    }
    assert.equal(body.rom_id, GAME.id);
    assert.equal(body.user_id, 1, "RomMState's user_id has no default");
    assert.equal(body.file_name, "Chrono Trigger (USA).state1");
    assert.equal(body.file_size_bytes, state.length);
    assert.equal(body.emulator, "snes9x");
    assert.equal(body.screenshot, null);
    assert.equal(typeof body.updated_at, "string");
    assert.match(body.content_hash, /^[0-9a-f]{32}$/);
    assert.deepEqual(await served(host, body.download_path), state, "download_path, query and all, serves the bytes");
  });

  it("is found by Argosy under the address the plugin is mounted at, as Retrofit resolves the path", async () => {
    const host = setup();
    await upload(GAME.id, "a.state1", bytes(300), { shot: bytes(200, 2) });
    await saveStore(host, SIGNED_IN).put({ romId: GAME.id, fileName: "a.srm", bytes: bytes(64) });
    const paths = async (agent: string) => {
      const [state] = bodyOf(await dispatch({ method: "GET", path: "/api/states", headers: { "User-Agent": agent } }));
      const [save] = bodyOf(await dispatch({ method: "GET", path: "/api/saves", headers: { "User-Agent": agent } }));
      return [state.download_path, state.screenshot.download_path, save.download_path] as string[];
    };
    // Retrofit's `@Url` is OkHttp's resolve against the base, which a leading slash takes to the host's root.
    for (const path of await paths("okhttp/4.12.0")) {
      assert.match(new URL(path, "http://ether:32420/romm/").href, /^http:\/\/ether:32420\/romm\/api\/(states|saves)\/\d+\//);
    }
    for (const path of await paths("Go-http-client/1.1")) assert.match(path, /^\/api\//, "Grout joins it as text");
  });

  it("keeps the thumbnail with the state and serves it from the screenshot's download_path", async () => {
    const host = setup();
    const shot = bytes(3_000, 7);
    const body = bodyOf(await upload(GAME.id, "Chrono Trigger (USA).state2", bytes(5_000), { shot }));
    assert.equal(body.screenshot.file_name, "Chrono Trigger (USA).state2.png");
    assert.equal(body.screenshot.is_gallery, false, "a state's thumbnail is not a gallery shot");
    assert.deepEqual(await served(host, body.screenshot.download_path), shot);
    const gallery = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${GAME.id}` })).user_screenshots;
    assert.equal(gallery.length, 0, "and it stays out of the gallery");
  });

  it("replaces the state already under that name, keeping its id", async () => {
    setup();
    const first = bodyOf(await upload(GAME.id, "a.state", bytes(1_000, 1)));
    const second = bodyOf(await upload(GAME.id, "a.state", bytes(2_000, 2)));
    assert.equal(second.id, first.id);
    assert.equal(second.file_size_bytes, 2_000);
    assert.equal(second.created_at, first.created_at);
    assert.equal(bodyOf(await upload(OTHER.id, "a.state", bytes(10))).id === first.id, false, "the same name on another game is another state");
  });

  it("sets the game's last played time", async () => {
    setup();
    await upload(GAME.id, "a.state", bytes(100));
    const row = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${GAME.id}` })).rom_user;
    assert.ok(Math.abs(Date.parse(row.last_played) - Date.now()) < 5_000);
    assert.equal(row.now_playing, false, "only a play session marks it now playing");
  });

  it("records the uploading device, and refuses one never registered", async () => {
    setup();
    const device = bodyOf(await dispatch({ method: "POST", path: "/api/devices", body: { name: "Retroid", platform: "android", client: "argosy" } }));
    assert.equal(bodyOf(await upload(GAME.id, "a.state", bytes(100), { query: `&device_id=${device.id}` })).origin_device_id, device.id);
    assert.equal((await upload(GAME.id, "a.state", bytes(100), { query: "&device_id=nope" })).status, 404);
  });

  it("refuses an unknown game, a missing part and a body Ether could not have passed", async () => {
    setup();
    assert.equal((await upload(999_999, "a.state", bytes(100))).status, 404);
    const shotOnly = multipart([{ name: "screenshotFile", fileName: "a.png", bytes: bytes(10), type: "image/png" }]);
    assert.equal((await dispatch({ method: "POST", path: `/api/states?rom_id=${GAME.id}`, ...shotOnly })).status, 422, "no stateFile");
    assert.equal((await upload(0, "a.state", bytes(100))).status, 422, "no rom_id");
  });

  it("refuses with 507 past the state budget, leaving what is stored", async () => {
    // States leave room for saves (ADR-0056): they stop at STATE_BUDGET_BYTES of the shared 1 GiB.
    // Sizes are the staged ones, so no test holds hundreds of MiB.
    const host = setup();
    const store = stateStore(host, SIGNED_IN);
    const each = Math.floor(STATE_BUDGET_BYTES / 2) - 1024;
    const put = (name: string, seed: number) =>
      store.add({ romId: GAME.id, platformSlug: "gb", fileName: name, staged: host.stage(bytes(64, seed), { size: each }) });
    await put("s1.state", 1);
    await put("s2.state", 2);
    await assert.rejects(() => put("one-more.state", 3), (caught: unknown) => (caught as { status?: number }).status === 507);
    assert.equal((await store.records()).length, 2);
  });

  it("counts every viewer's states against the one budget (ADR-0085)", async () => {
    const host = setup();
    const each = Math.floor(STATE_BUDGET_BYTES / 2) - 1024;
    const put = (viewer: string, name: string, seed: number) =>
      stateStore(host, signedInAs(viewer)).add({ romId: GAME.id, platformSlug: "gb", fileName: name, staged: host.stage(bytes(64, seed), { size: each }) });
    await put("7", "alice.state", 1);
    await put("9", "bob.state", 2);
    await assert.rejects(() => put("11", "carol.state", 3), (caught: unknown) => (caught as { status?: number }).status === 507);
    assert.equal((await stateStore(host, signedInAs("11")).records()).length, 0);
  });
});

describe("a state Ether's durable storage has no room for", () => {
  it("is refused with 507, leaving what is stored", async () => {
    const host = setup();
    host.durableQuotaBytes = 100 * 1024;
    const store = stateStore(host, SIGNED_IN);
    await store.add({ romId: GAME.id, platformSlug: "gb", fileName: "a.state", bytes: bytes(60 * 1024, 1) });
    await assert.rejects(
      () => store.add({ romId: GAME.id, platformSlug: "gb", fileName: "b.state", bytes: bytes(60 * 1024, 2) }),
      (caught: unknown) => (caught as { status?: number }).status === 507,
    );
    assert.equal((await store.records()).length, 1);
    assert.equal(host.durable.size, 1);
  });

  it("does not leave the state's bytes behind when only its thumbnail was refused", async () => {
    // The state is stored first. Left there with no record it would be charged for ever, and each
    // retry would add another, so a full pool got fuller (ADR-0056: a refusal leaves what is stored).
    const host = setup();
    host.durableQuotaBytes = 100 * 1024;
    const store = stateStore(host, SIGNED_IN);
    await assert.rejects(
      () => store.add({ romId: GAME.id, platformSlug: "gb", fileName: "a.state", bytes: bytes(90 * 1024, 1), shot: { fileName: "a.png", bytes: bytes(20 * 1024, 2) } }),
      (caught: unknown) => (caught as { status?: number }).status === 507,
    );
    assert.equal((await store.records()).length, 0);
    await swept(host);
    assert.equal(host.durable.size, 0, "the state's blob was dropped again");
  });

  it("keeps a replaced state's bytes when the new thumbnail was refused", async () => {
    const host = setup();
    host.durableQuotaBytes = 100 * 1024;
    const store = stateStore(host, SIGNED_IN);
    const first = bytes(40 * 1024, 1);
    const kept = await store.add({ romId: GAME.id, platformSlug: "gb", fileName: "a.state", bytes: first });
    await assert.rejects(
      () => store.replace(kept.id, { bytes: bytes(40 * 1024, 3), shot: { fileName: "a.png", bytes: bytes(30 * 1024, 4) } }),
      (caught: unknown) => (caught as { status?: number }).status === 507,
    );
    assert.deepEqual(await contentOf(host, store, kept.id), first);
    await swept(host);
    assert.equal(host.durable.size, 1, "only the state the record still names");
  });
});

describe("GET /api/states", () => {
  it("is a bare array, narrowed by rom_id and platform_id", async () => {
    setup();
    await upload(GAME.id, "a.state", bytes(10));
    await upload(OTHER.id, "b.state", bytes(10));
    const all = bodyOf(await dispatch({ method: "GET", path: "/api/states" }));
    assert.ok(Array.isArray(all));
    assert.equal(all.length, 2);
    const mine = bodyOf(await dispatch({ method: "GET", path: `/api/states?rom_id=${GAME.id}` }));
    assert.deepEqual(mine.map((state: { file_name: string }) => state.file_name), ["a.state"]);
    const platform = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${OTHER.id}` })).platform_id;
    const onPlatform = bodyOf(await dispatch({ method: "GET", path: `/api/states?platform_id=${platform}` }));
    assert.ok(onPlatform.every((state: { rom_id: number }) => state.rom_id === OTHER.id) && onPlatform.length > 0);
    const ids = bodyOf(await dispatch({ method: "GET", path: "/api/states/identifiers" })) as number[];
    assert.deepEqual(new Set(ids), new Set(all.map((state: { id: number }) => state.id)));
  });

  it("answers one state by id, and 404 for one that is not there", async () => {
    setup();
    const created = bodyOf(await upload(GAME.id, "a.state", bytes(10)));
    assert.deepEqual(bodyOf(await dispatch({ method: "GET", path: `/api/states/${created.id}` })), created);
    assert.equal((await dispatch({ method: "GET", path: "/api/states/77" })).status, 404, "Argosy re-creates a state the server lost on a 404");
  });
});

describe("PUT /api/states/{id}", () => {
  it("writes new bytes under the state's own name, and a thumbnail alone leaves the bytes", async () => {
    const host = setup();
    const created = bodyOf(await upload(GAME.id, "Chrono Trigger (USA).state1", bytes(1_000, 1)));
    const next = bytes(1_500, 2);
    const updated = bodyOf(await replace(created.id, { state: next }));
    assert.equal(updated.id, created.id);
    assert.equal(updated.file_name, "Chrono Trigger (USA).state1", "the part's own name is ignored");
    assert.equal(updated.file_size_bytes, 1_500);
    assert.notEqual(updated.content_hash, created.content_hash);
    assert.deepEqual(await served(host, updated.download_path), next);

    const shot = bytes(800, 3);
    const thumbed = bodyOf(await replace(created.id, { shot }));
    assert.equal(thumbed.content_hash, updated.content_hash);
    assert.equal(thumbed.updated_at, updated.updated_at, "a thumbnail is not new content");
    assert.deepEqual(await served(host, thumbed.screenshot.download_path), shot);
    assert.deepEqual(await contentOf(host, stateStore(host, SIGNED_IN), created.id), next);
  });

  it("moves the origin with the content: new bytes from no device leave it unknown", async () => {
    setup();
    const device = bodyOf(await dispatch({ method: "POST", path: "/api/devices", body: { name: "Retroid", platform: "android", client: "argosy" } }));
    const created = bodyOf(await upload(GAME.id, "a.state", bytes(10), { query: `&device_id=${device.id}` }));
    assert.equal(bodyOf(await replace(created.id, { shot: bytes(10) })).origin_device_id, device.id);
    assert.equal(bodyOf(await replace(created.id, { state: bytes(20) })).origin_device_id, null);
  });

  it("answers 404 for a state that is not there", async () => {
    setup();
    assert.equal((await replace(5, { state: bytes(10) })).status, 404);
  });
});

describe("POST /api/states/delete", () => {
  it("removes the states and answers their ids", async () => {
    const host = setup();
    const a = bodyOf(await upload(GAME.id, "a.state", bytes(10), { shot: bytes(10) }));
    const b = bodyOf(await upload(GAME.id, "b.state", bytes(10)));
    assert.deepEqual(bodyOf(await dispatch({ method: "POST", path: "/api/states/delete", body: { states: [a.id] } })), [a.id]);
    assert.deepEqual(
      bodyOf(await dispatch({ method: "GET", path: "/api/states" })).map((state: { id: number }) => state.id),
      [b.id],
    );
    assert.equal(await stateStore(host, SIGNED_IN).get(a.id), null);
  });

  it("fails the whole batch on an unknown id, and refuses an empty one", async () => {
    setup();
    const a = bodyOf(await upload(GAME.id, "a.state", bytes(10)));
    assert.equal((await dispatch({ method: "POST", path: "/api/states/delete", body: { states: [a.id, 999] } })).status, 404);
    assert.equal(bodyOf(await dispatch({ method: "GET", path: "/api/states" })).length, 1, "nothing removed");
    assert.equal((await dispatch({ method: "POST", path: "/api/states/delete", body: { states: [] } })).status, 400);
  });
});
