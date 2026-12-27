// Gallery screenshots, as Argosy v3.0.0-beta.10 uploads and reads them.
//
// "Upload Screenshots" sends each screenshot taken during play with `ScreenshotUploader`: one OkHttp
// multipart part named `screenshotFile`, `rom_id` in the query, decoded as `RomMUserScreenshot`.
// `RomMGalleryService` then reads the rom's `user_screenshots` / `all_user_screenshots`, keeps the
// ones with `is_gallery`, and downloads each from `/api/screenshots/{id}/content`.

import { swept } from "./swept.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { configure } from "../src/plugin.ts";
import { VIEWER, dispatch, SIGNED_IN } from "./signed-in.ts";
import {
  MAX_SCREENSHOT_BYTES,
  SCREENSHOT_BUDGET_BYTES,
  ScreenshotError,
} from "../src/intake/screenshots.ts";
import { screenshotStore } from "../src/intake/keepsakes.ts";
import { base64Encode, utf8Encode } from "../src/sources/bytes.ts";
import { bodyOf } from "./body.ts";

// -- Argosy's model, as declared ---------------------------------------------------------------

type Kind = "long" | "string" | "boolean";
/** `[json name, kind, nullable, has default]`, from `RomMModels.kt` `RomMUserScreenshot`. */
type Field = [string, Kind, boolean, boolean];

const ROMM_USER_SCREENSHOT: Field[] = [
  ["id", "long", false, false],
  ["rom_id", "long", false, false],
  ["user_id", "long", true, true],
  ["file_name", "string", true, true],
  ["file_extension", "string", true, true],
  ["download_path", "string", true, true],
  ["is_gallery", "boolean", false, true],
  ["is_public", "boolean", false, true],
  ["created_at", "string", true, true],
  ["updated_at", "string", true, true],
  ["username", "string", true, true],
];

/** What Moshi codegen would do with this object: the reason it throws, or null when it decodes. */
function moshiRejects(value: unknown, fields: Field[]): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return "not an object";
  const object = value as Record<string, unknown>;
  for (const [name, kind, nullable, hasDefault] of fields) {
    if (!(name in object)) {
      if (!hasDefault) return `required ${name} missing`;
      continue;
    }
    const field = object[name];
    if (field === null) {
      if (!nullable) return `non-null ${name} was null`;
      continue;
    }
    const ok =
      kind === "long" ? Number.isSafeInteger(field) : kind === "string" ? typeof field === "string" : typeof field === "boolean";
    if (!ok) return `${name} is not a ${kind}`;
  }
  return null;
}

// -- Argosy's request, as OkHttp frames it -----------------------------------------------------

/**
 * `MultipartBody.Part.createFormData("screenshotFile", file.name, file.asRequestBody(type))` in a
 * Retrofit `@Multipart` call: `--boundary` CRLF before the part, its `Content-Type` and
 * `Content-Length`, CRLF after the body, then `--boundary--` CRLF.
 */
function okhttpScreenshot(fileName: string, bytes: Uint8Array, type = "image/png", boundary = "5b0e4f2c-1a7d-4c3e-8f90-2d6b1e4a7c35") {
  const head = utf8Encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="screenshotFile"; filename="${fileName.replace(/"/g, "%22")}"\r\n` +
      `Content-Type: ${type}\r\nContent-Length: ${bytes.length}\r\n\r\n`,
  );
  const tail = utf8Encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + bytes.length + tail.length);
  body.set(head, 0);
  body.set(bytes, head.length);
  body.set(tail, head.length + bytes.length);
  const contentType = `multipart/form-data; boundary=${boundary}`;
  return { headers: { "Content-Type": contentType }, bodyBase64: base64Encode(body), contentType };
}

/** A PNG signature and enough bytes to break a text decoder: NULs, CRLFs, a fake delimiter, high bytes. */
function png(length = 4096, seed = 1): Uint8Array {
  const out = new Uint8Array(length);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let state = seed >>> 0 || 1;
  for (let i = 8; i < length; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    out[i] = state & 0xff;
  }
  if (length > 200) out.set(utf8Encode("\r\n--5b0e4f2c\r\n"), 100);
  out.set([0x0d, 0x0a], length - 2);
  return out;
}

function useFixture(): MemoryHost {
  const host = new MemoryHost();
  configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  return host;
}

const GAME = FIXTURE_GAMES[0]!;

function upload(romId: number, fileName: string, bytes: Uint8Array, type?: string) {
  return dispatch({ method: "POST", path: `/api/screenshots?rom_id=${romId}`, ...okhttpScreenshot(fileName, bytes, type) });
}

describe("POST /api/screenshots, as Argosy's ScreenshotUploader sends it", () => {
  it("stores the exact bytes and answers a RomMUserScreenshot", async () => {
    const host = useFixture();
    const bytes = png();
    const response = await upload(GAME.id, "Screenshot_20261123-101500.png", bytes);
    const shot = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(shot));
    assert.equal(moshiRejects(shot, ROMM_USER_SCREENSHOT), null, JSON.stringify(shot));
    assert.equal(shot.rom_id, GAME.id);
    assert.equal(shot.user_id, Number(VIEWER), "the signed-in viewer's RomM user");
    assert.equal(shot.file_name, "Screenshot_20261123-101500.png");
    assert.equal(shot.file_extension, "png");
    assert.equal(shot.file_size_bytes, bytes.length);
    assert.equal(shot.is_gallery, true, "an upload is a gallery shot, or Argosy's gallery drops it");
    assert.equal(shot.is_public, false);
    assert.match(shot.download_path, new RegExp(`^/api/screenshots/${shot.id}/content\\?`));
    assert.deepEqual([...host.durable.values()], [bytes]);
  });

  it("carries every key of RomM's ScreenshotSchema", async () => {
    useFixture();
    const shot = bodyOf(await upload(GAME.id, "a.png", png(64)));
    for (const key of [
      "id", "rom_id", "user_id", "file_name", "file_name_no_tags", "file_name_no_ext", "file_extension",
      "file_path", "file_size_bytes", "full_path", "download_path", "missing_from_fs", "created_at",
      "updated_at", "is_gallery", "is_public",
    ]) {
      assert.ok(key in shot, `missing ${key}`);
    }
  });

  it("replaces a re-upload of the same name in place, keeping its id", async () => {
    const host = useFixture();
    const first = bodyOf(await upload(GAME.id, "same.png", png(100, 1)));
    const again = bodyOf(await upload(GAME.id, "same.png", png(200, 2)));
    assert.equal(again.id, first.id);
    assert.equal(again.created_at, first.created_at);
    assert.equal(again.file_size_bytes, 200);
    assert.equal((await screenshotStore(host, SIGNED_IN).list(GAME.id)).length, 1);
  });

  it("refuses what RomM refuses, with the codes Argosy treats as final", async () => {
    const host = useFixture();
    assert.equal((await upload(9999, "a.png", png(64))).status, 404, "an unknown rom");
    assert.equal((await upload(GAME.id, "notes.txt", png(64), "text/plain")).status, 400, "not an image");
    await assert.rejects(
      () => screenshotStore(host, SIGNED_IN).put({ romId: GAME.id, platformSlug: "gb", fileName: "big.png", staged: host.stage(png(64), { size: MAX_SCREENSHOT_BYTES + 1 }) }),
      (caught: unknown) => caught instanceof ScreenshotError && caught.status === 413,
    );
    const noRom = await dispatch({ method: "POST", path: "/api/screenshots", ...okhttpScreenshot("a.png", png(64)) });
    assert.equal(noRom.status, 422);
    const json = await dispatch({ method: "POST", path: `/api/screenshots?rom_id=${GAME.id}`, body: { data: "AAAA" } });
    assert.equal(json.status, 400);
  });

  it("keeps a staged full-screen shot durably, never reading it", async () => {
    const host = useFixture();
    const bytes = png(3 * 1024 * 1024);
    const staged = host.stage(bytes);
    const response = await dispatch({
      method: "POST",
      path: `/api/screenshots?rom_id=${GAME.id}`,
      upload: { files: [{ ...staged, field: "screenshotFile", filename: "full.png" }] },
    } as unknown as Parameters<typeof dispatch>[0]);
    const shot = bodyOf(response);
    assert.equal(response.status, 200, JSON.stringify(shot));
    assert.equal(shot.file_size_bytes, bytes.length);
    assert.equal(host.durable.size, 1);
    await dispatch({ method: "DELETE", path: `/api/screenshots/${shot.id}` });
    await swept(host);
    assert.equal(host.durable.size, 0, "its bytes go with it");
  });

  it("answers 507 once the screenshot budget is spent, and takes uploads again after a delete", async () => {
    const host = useFixture();
    const store = screenshotStore(host, SIGNED_IN);
    const put = (n: number) =>
      store.put({ romId: GAME.id, platformSlug: "gb", fileName: `shot-${n}.png`, staged: host.stage(png(64, n + 1), { size: MAX_SCREENSHOT_BYTES }) });
    const fit = Math.floor(SCREENSHOT_BUDGET_BYTES / MAX_SCREENSHOT_BYTES);
    const first = await put(0);
    for (let i = 1; i < fit; i += 1) await put(i);
    await assert.rejects(() => put(fit), (caught: unknown) => caught instanceof ScreenshotError && caught.status === 507 && /space is full/.test(caught.message));
    await store.remove(first.id);
    await put(fit);
  });

  it("answers 507 when Ether's durable storage is full, storing nothing", async () => {
    const host = useFixture();
    host.durableQuotaBytes = 1024;
    assert.equal((await upload(GAME.id, "a.png", png(4096))).status, 507);
    assert.equal((await screenshotStore(host, SIGNED_IN).list(GAME.id)).length, 0, "nothing half-stored");
  });
});

describe("GET /api/screenshots/{id}/content", () => {
  it("serves the uploaded bytes as an inline image of the right type", async () => {
    const host = useFixture();
    const bytes = png(5000, 3);
    const shot = bodyOf(await upload(GAME.id, "round trip.png", bytes));
    const fetched = await dispatch({ method: "GET", path: `/api/screenshots/${shot.id}/content` });
    assert.equal(fetched.status, 200);
    assert.ok(fetched.blob, "the bytes are a blob Ether serves, not a body");
    assert.equal(fetched.headers?.["Content-Type"], "image/png");
    assert.match(fetched.headers?.["Content-Disposition"] ?? "", /^inline; filename="round trip\.png"$/);
    assert.deepEqual(new Uint8Array(await host.cache.open(fetched.blob!.ref)), bytes);
  });

  it("follows download_path, query and all", async () => {
    useFixture();
    const shot = bodyOf(await upload(GAME.id, "a.jpg", png(64), "image/jpeg"));
    const [path, query] = (shot.download_path as string).split("?");
    const fetched = await dispatch({
      method: "GET",
      path: path!,
      query: Object.fromEntries(new URLSearchParams(query)),
    });
    assert.equal(fetched.status, 200);
    assert.equal(fetched.headers?.["Content-Type"], "image/jpeg");
  });

  it("serves an image RomM does not inline as an attachment", async () => {
    useFixture();
    const shot = bodyOf(await upload(GAME.id, "a.bmp", png(64), "image/bmp"));
    const fetched = await dispatch({ method: "GET", path: `/api/screenshots/${shot.id}/content` });
    assert.equal(fetched.headers?.["Content-Type"], "application/octet-stream");
    assert.match(fetched.headers?.["Content-Disposition"] ?? "", /^attachment;/);
  });

  it("answers 404 for a screenshot that does not exist, and after a delete", async () => {
    useFixture();
    const shot = bodyOf(await upload(GAME.id, "a.png", png(64)));
    assert.equal((await dispatch({ method: "GET", path: `/api/screenshots/${shot.id}` })).status, 200);
    assert.equal((await dispatch({ method: "DELETE", path: `/api/screenshots/${shot.id}` })).status, 200);
    for (const path of [`/api/screenshots/${shot.id}`, `/api/screenshots/${shot.id}/content`]) {
      assert.equal((await dispatch({ method: "GET", path })).status, 404, path);
    }
    assert.equal((await dispatch({ method: "DELETE", path: `/api/screenshots/${shot.id}` })).status, 404);
  });
});

describe("a rom's detail, as RomMGalleryService reads it", () => {
  it("lists the rom's screenshots newest first in user_screenshots and all_user_screenshots", async () => {
    useFixture();
    const other = FIXTURE_GAMES.find((game) => game.id !== GAME.id)!;
    const older = bodyOf(await upload(GAME.id, "older.png", png(64, 1)));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newer = bodyOf(await upload(GAME.id, "newer.png", png(64, 2)));
    await upload(other.id, "elsewhere.png", png(64, 3));

    const detail = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${GAME.id}` }));
    assert.deepEqual(detail.user_screenshots.map((shot: { id: number }) => shot.id), [newer.id, older.id]);
    assert.deepEqual(detail.all_user_screenshots.map((shot: { id: number }) => shot.id), [newer.id, older.id]);
    for (const shot of [...detail.user_screenshots, ...detail.all_user_screenshots]) {
      assert.equal(moshiRejects(shot, ROMM_USER_SCREENSHOT), null, JSON.stringify(shot));
      assert.equal(shot.is_gallery, true);
    }
    for (const shot of detail.all_user_screenshots) assert.equal(shot.username, "ether");
  });

  it("answers empty lists for a rom with none", async () => {
    useFixture();
    const detail = bodyOf(await dispatch({ method: "GET", path: `/api/roms/${GAME.id}` }));
    assert.deepEqual(detail.user_screenshots, []);
    assert.deepEqual(detail.all_user_screenshots, []);
  });
});
