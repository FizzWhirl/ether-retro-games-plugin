// The RomM save-state endpoints, over the KV-backed state store (`intake/states.ts`).
//
// RomM's `endpoints/states.py`, read at `f3ea3e498`. Argosy's `StateCacheManager` calls five of them:
// `GET /api/states?rom_id=` before a launch, `POST /api/states?rom_id=&emulator=` with a `stateFile`
// part and an optional `screenshotFile`, `PUT /api/states/{id}` with either part, `GET
// /api/states/{id}` for the server's name of a state, and `POST /api/states/delete`. It downloads a
// state and its thumbnail from their `download_path`s.
//
// Also served: `GET /api/states/identifiers`. Not served: the owner-only annotations (`favorite`,
// `labels`), `visibility` (a state stays private to its viewer) and `file-name`; no client here calls them, and a state
// answers RomM's defaults for each (`is_favorite: false`, `labels: []`, `is_public: false`).
//
// RomM sets the game's last played time on every upload and replacement, and so does this.

import { partSize, type Keepable } from "../intake/durable.ts";
import { stateStore } from "../intake/keepsakes.ts";
import { error, json, type Response } from "../http.ts";
import type { Context } from "./routes.ts";
import { idList, keepableOf, multipartOf, type MultipartPart } from "./saves.ts";
import { withClientPaths } from "./discs.ts";
import { StateError, statePayload, type StateRecord } from "../intake/states.ts";
import { DeviceStore } from "../intake/devices.ts";
import { RomUserStore } from "../intake/rom-user.ts";
import { screenshotContentType } from "../intake/screenshots.ts";
import { CatalogueUnavailable } from "../catalogue.ts";
import { platformId } from "./payload.ts";

/** RomM's `EMULATOR_MAX_LENGTH`, for `emulator` and `core`. */
const EMULATOR_MAX_LENGTH = 255;

/** `GET /api/states` — the caller's states, narrowed by `rom_id`, `rom_ids` and `platform_id`. */
export async function states(ctx: Context): Promise<Response> {
  // `narrow_rom_id_scope`: `rom_id` and `rom_ids` together.
  const wanted = idList([...ctx.query.getAll("rom_id"), ...ctx.query.getAll("rom_ids")]).map((part) => Number.parseInt(part, 10));
  if (wanted.some((id) => !Number.isSafeInteger(id))) return error(422, "rom_id and rom_ids must be integers");
  let records = await stateStore(ctx.host, ctx.viewer).records(wanted.length > 0 ? wanted : undefined);
  const platform = ctx.query.get("platform_id");
  if (platform !== null && platform.trim() !== "") {
    const id = Number.parseInt(platform, 10);
    if (!Number.isSafeInteger(id)) return error(422, "platform_id must be an integer");
    const kept: StateRecord[] = [];
    for (const record of records) if (platformId(await platformOf(ctx, record)) === id) kept.push(record);
    records = kept;
  }
  return json(200, records.map((record) => withClientPaths(ctx.headers, statePayload(record))));
}

/** `GET /api/states/identifiers` — the ids of the caller's states. */
export async function stateIdentifiers(ctx: Context): Promise<Response> {
  return json(200, (await stateStore(ctx.host, ctx.viewer).ids()).sort((a, b) => a - b));
}

/** `GET /api/states/{id}`. */
export async function state(ctx: Context, id: number): Promise<Response> {
  const record = await stateStore(ctx.host, ctx.viewer).get(id);
  if (!record) return error(404, `State with ID ${id} not found`);
  return json(200, withClientPaths(ctx.headers, statePayload(record)));
}

/**
 * `GET /api/states/{id}/content` — the state's bytes, served by Ether as a save's are: a guest body
 * is text, and Argosy writes the body straight to its state file. The blob is the state's own
 * durable ref, streamed by Ether from disk (ether#882).
 */
export async function stateContent(ctx: Context, id: number): Promise<Response> {
  const store = stateStore(ctx.host, ctx.viewer);
  const record = await store.get(id);
  if (!record) return error(404, `State with ID ${id} not found`);
  return {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${safeHeaderName(record.fileName)}"`,
    },
    body: "",
    blob: { ref: record.blob },
  };
}

/** `GET /api/states/{id}/screenshot` — the state's thumbnail. Not a RomM route: RomM serves it as a screenshot. */
export async function stateScreenshot(ctx: Context, id: number): Promise<Response> {
  const store = stateStore(ctx.host, ctx.viewer);
  const record = await store.get(id);
  if (!record?.shot) return error(404, "Screenshot not found");
  const { type, inline } = screenshotContentType(record.shot.fileName);
  return {
    status: 200,
    headers: {
      "Content-Type": type,
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${safeHeaderName(record.shot.fileName)}"`,
    },
    body: "",
    blob: { ref: record.shot.blob },
  };
}

/**
 * `POST /api/states?rom_id=` — upload a state (RomM `add_state`).
 *
 * A `stateFile` part is required and a `screenshotFile` part optional; `emulator`, `core` and
 * `device_id` are query parameters. An unknown device or game is a 404, as in RomM; a state under a
 * name the game already has replaces it.
 */
export async function uploadState(ctx: Context): Promise<Response> {
  const romId = idParam(ctx.query.get("rom_id"));
  if (romId === null) return error(422, "rom_id is required and must be a positive integer");
  const emulator = textParam(ctx, "emulator");
  const core = textParam(ctx, "core");
  if (emulator === "invalid" || core === "invalid") return error(422, `emulator and core may be at most ${EMULATOR_MAX_LENGTH} characters`);
  // RomM files a state under a folder named for its emulator (`check_emulator_folder_name`).
  if (emulator !== null && (/[/\\]/.test(emulator) || emulator === "." || emulator === "..")) return error(400, "emulator must be a folder name");

  const parts = multipartOf(ctx);
  if (parts === null) return error(422, "a state upload must be multipart/form-data with a stateFile part");
  if ("detail" in parts) return error(400, parts.detail);
  const file = parts.find((part) => part.name === "stateFile");
  if (file === undefined) return error(422, "the multipart upload carried no stateFile part");
  if (file.fileName.trim() === "") return error(400, "State file has no filename");

  const game = await ctx.catalogue.item(romId);
  if (!game) return error(404, `Rom with ID ${romId} not found`);
  const deviceId = await deviceParam(ctx);
  if (deviceId !== null && typeof deviceId === "object") return deviceId;

  try {
    const record = await stateStore(ctx.host, ctx.viewer).add({
      romId,
      platformSlug: game.platformSlug,
      fileName: file.fileName,
      ...keepableOf(file),
      emulator,
      ...(core !== null ? { core } : {}),
      ...(deviceId !== null ? { originDeviceId: deviceId } : {}),
      shot: shotOf(parts),
    });
    await played(ctx, romId);
    return json(200, withClientPaths(ctx.headers, statePayload(record)));
  } catch (caught) {
    if (caught instanceof StateError) return error(caught.status, caught.message);
    throw caught;
  }
}

/**
 * `PUT /api/states/{id}` — new bytes, a new thumbnail, or both (RomM `update_state`). The state keeps
 * its name whatever the part is called. New bytes record the writing device as the origin, or none
 * when the request names none: the origin follows the content.
 */
export async function updateState(ctx: Context, id: number): Promise<Response> {
  const parts = multipartOf(ctx);
  if (parts !== null && "detail" in parts) return error(400, parts.detail);
  const store = stateStore(ctx.host, ctx.viewer);
  const existing = await store.get(id);
  if (!existing) return error(404, `State with ID ${id} not found`);
  // After the state, as a save's is: naming a device can put it back in the list (`active`), and a refusal must not.
  const deviceId = await deviceParam(ctx);
  if (deviceId !== null && typeof deviceId === "object") return deviceId;

  const file = parts?.find((part) => part.name === "stateFile" && partSize(part) > 0);
  const shot = parts === null ? null : shotOf(parts);
  try {
    const record = await store.replace(id, {
      ...(file !== undefined ? { ...keepableOf(file), originDeviceId: deviceId } : {}),
      ...(shot !== null ? { shot } : {}),
    });
    if (record === null) return error(404, `State with ID ${id} not found`);
    await played(ctx, record.romId);
    return json(200, withClientPaths(ctx.headers, statePayload(record)));
  } catch (caught) {
    if (caught instanceof StateError) return error(caught.status, caught.message);
    throw caught;
  }
}

/**
 * `POST /api/states/delete` — `{"states": [ids]}` in, the same ids out (RomM `delete_states`). An
 * empty list is a 400, and an id that names no state fails the whole batch with a 404 before
 * anything is removed.
 */
export async function deleteStates(ctx: Context): Promise<Response> {
  let ids: unknown;
  try {
    ids = (JSON.parse(ctx.body || "{}") as { states?: unknown })?.states;
  } catch {
    return error(422, "the request body must be JSON");
  }
  if (!Array.isArray(ids) || !ids.every((id) => Number.isSafeInteger(id))) return error(422, "states must be a list of state ids");
  if (ids.length === 0) return error(400, "No states were provided");
  const store = stateStore(ctx.host, ctx.viewer);
  const held = new Set(await store.ids());
  const missing = (ids as number[]).find((id) => !held.has(id));
  if (missing !== undefined) return error(404, `State with ID ${missing} not found`);
  for (const id of new Set(ids as number[])) await store.remove(id);
  return json(200, ids);
}

/** RomM sets the last played time on each state write (`update_rom_user`, `last_played` only). */
async function played(ctx: Context, romId: number): Promise<void> {
  const now = Date.now();
  await new RomUserStore(ctx.host.kv, ctx.viewer).update(romId, { lastPlayed: now }, now);
}

/** The thumbnail part, when one came with a name and bytes. Its limits are the state's (`MAX_STATE_BYTES`). */
function shotOf(parts: MultipartPart[]): (Keepable & { fileName: string }) | null {
  const part = parts.find((entry) => entry.name === "screenshotFile");
  if (part === undefined || part.fileName.trim() === "" || partSize(part) === 0) return null;
  return { fileName: part.fileName, ...keepableOf(part) };
}

/** `device_id`, marked seen and put back when the list had dropped it, as for a save (`active`): its id, null when absent, or RomM's 404. */
async function deviceParam(ctx: Context): Promise<string | null | Response> {
  const deviceId = (ctx.query.get("device_id") ?? "").trim();
  if (deviceId === "") return null;
  if (!(await new DeviceStore(ctx.host.kv, ctx.viewer).active(deviceId))) return error(404, `Device with ID ${deviceId} not found`);
  return deviceId;
}

/** The state's platform: the catalogue's when it has the game, else the one recorded at upload. */
async function platformOf(ctx: Context, record: StateRecord): Promise<string> {
  try {
    return (await ctx.catalogue.item(record.romId))?.platformSlug ?? record.platformSlug;
  } catch (caught) {
    // A platform being rebuilt still owns its games, and the error says which (ADR-0028).
    if (caught instanceof CatalogueUnavailable && caught.slugs.length === 1) return caught.slugs[0]!;
    throw caught;
  }
}

function textParam(ctx: Context, name: string): string | null | "invalid" {
  const value = (ctx.query.get(name) ?? "").trim();
  if (value === "") return null;
  return value.length > EMULATOR_MAX_LENGTH ? "invalid" : value;
}

function idParam(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function safeHeaderName(fileName: string): string {
  return fileName.replace(/["\\\r\n]/g, "_");
}
