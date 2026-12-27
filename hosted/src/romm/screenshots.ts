// The RomM screenshot endpoints, over the screenshot store (`intake/screenshots.ts`).
//
// RomM 5.4.1 (`endpoints/screenshots.py`) has four: `POST /api/screenshots?rom_id=` with a
// `screenshotFile` part, `GET /api/screenshots/{id}/content`, `PUT /api/screenshots/{id}` (toggle
// `is_public`) and `DELETE /api/screenshots/{id}`. Argosy calls the first two (`uploadScreenshot`,
// `downloadScreenshotContent`) and reads the rest from a rom's `user_screenshots` /
// `all_user_screenshots`.
//
// Served here: the upload, the content, the delete (no client sends it, but without it nothing can
// free the screenshot budget), and `GET /api/screenshots/{id}`, which RomM does not have, for a
// caller that holds an id and wants its metadata. Each is the asking viewer's own, and another
// viewer's id answers not-found (ADR-0085). `PUT` is not served: no client sends it, so a screenshot
// stays private to its viewer, as a RomM upload starts.

import { error, json, type Response } from "../http.ts";
import type { Context } from "./routes.ts";
import { keepableOf, multipartOf, type MultipartPart } from "./saves.ts";
import {
  ScreenshotError,
  screenshotContentType,
  screenshotPayload,
} from "../intake/screenshots.ts";
import { screenshotStore } from "../intake/keepsakes.ts";
import { baseOf } from "../sources/names.ts";

/**
 * `POST /api/screenshots?rom_id=` — upload a gallery screenshot (RomM `add_screenshot`).
 *
 * Argosy's `ScreenshotUploader` sends one OkHttp multipart part named `screenshotFile`, with the
 * file's name and image type, and `rom_id` in the query. It records 400, 404, 413 and 415 as a
 * permanent rejection and retries anything else later, so a full store answers 507 (try again once
 * there is room) and an oversized or unsupported file answers 413 / 400.
 */
export async function uploadScreenshot(ctx: Context): Promise<Response> {
  const romId = idParam(ctx.query.get("rom_id"));
  if (romId === null) return error(422, "rom_id is required and must be a positive integer");

  const parts = multipartOf(ctx);
  if (parts === null) return error(400, "a screenshot upload must be multipart/form-data with a screenshotFile part");
  if ("detail" in parts) return error(400, parts.detail);
  const file = screenshotPart(parts);
  if (file === undefined) return error(400, "the multipart upload carried no screenshotFile part");

  // RomM 404s an upload for a rom it does not have; the client then stops retrying it.
  const game = await ctx.catalogue.item(romId);
  if (!game) return error(404, `Rom with ID ${romId} not found`);

  try {
    const record = await screenshotStore(ctx.host, ctx.viewer).put({
      romId,
      platformSlug: game.platformSlug,
      fileName: baseOf(file.fileName.trim()),
      ...keepableOf(file),
    });
    return json(200, screenshotPayload(record, ctx.viewer.userId));
  } catch (caught) {
    if (caught instanceof ScreenshotError) return error(caught.status, caught.message);
    throw caught;
  }
}

/** `GET /api/screenshots/{id}` — one screenshot's metadata. Not a RomM route; see the header. */
export async function screenshot(ctx: Context, id: number): Promise<Response> {
  const record = await screenshotStore(ctx.host, ctx.viewer).get(id);
  if (!record) return error(404, "Screenshot not found");
  return json(200, screenshotPayload(record, ctx.viewer.userId));
}

/**
 * `GET /api/screenshots/{id}/content` — the image (RomM `download_screenshot`).
 *
 * The bytes, streamed by Ether from its durable storage as the save content route does, and Argosy's `RomMGalleryService` writes the body straight to its cache file. The type is
 * RomM's: PNG, JPEG, WebP and GIF inline with their own type, any other image as an
 * `application/octet-stream` attachment.
 */
export async function screenshotContent(ctx: Context, id: number): Promise<Response> {
  const store = screenshotStore(ctx.host, ctx.viewer);
  const record = await store.get(id);
  if (!record) return error(404, "Screenshot not found");
  const { type, inline } = screenshotContentType(record.fileName);
  return {
    status: 200,
    headers: {
      "Content-Type": type,
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${record.fileName.replace(/["\\\r\n]/g, "_")}"`,
    },
    body: "",
    blob: { ref: record.blob },
  };
}

/** `DELETE /api/screenshots/{id}` — remove a screenshot (RomM `delete_screenshot`). */
export async function deleteScreenshot(ctx: Context, id: number): Promise<Response> {
  const removed = await screenshotStore(ctx.host, ctx.viewer).remove(id);
  if (!removed) return error(404, "Screenshot not found");
  return json(200, { ok: true });
}

/** RomM's `screenshotFile` part, else the first file part. */
function screenshotPart(parts: MultipartPart[]): MultipartPart | undefined {
  return parts.find((part) => part.name === "screenshotFile") ?? parts.find((part) => part.fileName !== "");
}

function idParam(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}
