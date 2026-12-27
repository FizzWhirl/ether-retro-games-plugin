// The RomM play-session and activity routes, over `intake/play-sessions.ts`.
//
// Argosy turns both on when the heartbeat reports RomM 5.4.1 (`supportsPlaySessionIngest`): it
// uploads every finished play, pulls the other devices' plays back to total play time across them,
// and heartbeats while a game runs. Before these routes it got a 404 on each and kept the sessions
// unsent. The wire shapes and status codes are RomM's (`backend/endpoints/play_sessions.py`,
// `endpoints/activity.py`, `endpoints/responses/play_session.py` and `activity.py`, read at
// `f3ea3e498`, 2026-11-25). Plays are each viewer's own, filed by their device; "now playing" is
// filed under its player and listed for every viewer, as RomM lists every user's (ADR-0085). No
// tokens are bound to a device, so RomM's "token bound to another device" refusals do not arise.

import { ActivityStore, PlaySessionStore, type Activity, type PlaySession, type SessionEntry } from "../intake/play-sessions.ts";
import { DeviceStore } from "../intake/devices.ts";
import { RomUserStore } from "../intake/rom-user.ts";
import { rommUserId, viewerNameOf } from "../intake/viewer.ts";
import { displayName, rommSlug } from "../sources/platforms.ts";
import { error, instantParam, json, type Response } from "../http.ts";
import type { Context } from "./routes.ts";

/** RomM's `MAX_BATCH_SIZE`. */
const MAX_BATCH = 100;
/** RomM's default page (`PAGE_QUERY`). */
const DEFAULT_LIMIT = 50;
/** The user name `/api/users/me` answers for a viewer Ether gave no name. */
const USERNAME = "ether";

/** `POST /api/play-sessions` — record a batch of plays from one device. */
export async function ingestPlaySessions(ctx: Context): Promise<Response> {
  const body = parseObject(ctx.body);
  if (body === null) return error(422, "the request body must be a JSON object");
  if (!Array.isArray(body.sessions) || body.sessions.length === 0) return error(400, "Payload must contain at least one session");
  if (body.sessions.length > MAX_BATCH) return error(400, `Batch size exceeds maximum of ${MAX_BATCH}`);

  const entries: SessionEntry[] = [];
  for (const [index, raw] of body.sessions.entries()) {
    const entry = parseEntry(raw);
    if (typeof entry === "string") return error(422, `sessions[${index}]: ${entry}`);
    entries.push(entry);
  }

  // RomM records the session against the device only when the user has it, and against no device
  // otherwise (`_resolve_device`); a game nobody can see is kept as no game (`resolved_rom_id`).
  const asked = typeof body.device_id === "string" ? body.device_id.trim() : "";
  const deviceId = asked !== "" && (await new DeviceStore(ctx.host.kv, ctx.viewer).get(asked)) ? asked : "";
  const known = await knownRoms(ctx, entries.map((entry) => entry.romId));
  const resolved = entries.map((entry) => ({ ...entry, romId: entry.romId !== null && known.has(entry.romId) ? entry.romId : null }));

  const now = Date.now();
  const results = await new PlaySessionStore(ctx.host.kv, ctx.viewer).ingest(deviceId, resolved, now);
  // RomM's side effect (`_apply_play_to_rom_user`): each game's newest new play becomes its last
  // played, marks it as now playing and puts an unset or "finished" status back to "incomplete".
  // Only sessions created by this upload count; a duplicate moves nothing.
  const latest = new Map<number, number>();
  for (const result of results) {
    const romId = result.status === "created" ? resolved[result.index]?.romId : null;
    if (romId === null || romId === undefined) continue;
    const end = resolved[result.index]!.end;
    if ((latest.get(romId) ?? -Infinity) < end) latest.set(romId, end);
  }
  const romUsers = new RomUserStore(ctx.host.kv, ctx.viewer);
  for (const [romId, end] of latest) await romUsers.played(romId, end, now);
  if (deviceId !== "") await new DeviceStore(ctx.host.kv, ctx.viewer).seen(deviceId);
  const created = results.filter((result) => result.status === "created").length;
  return json(201, {
    results: results.map((result) =>
      result.status === "error"
        ? { index: result.index, status: "error", id: null, detail: result.detail }
        : { index: result.index, status: result.status, id: result.id, detail: null },
    ),
    created_count: created,
    skipped_count: entries.length - created,
  });
}

/** `GET /api/play-sessions` — plays, newest first, by game, device and start time. */
export async function playSessions(ctx: Context): Promise<Response> {
  const romId = intParam(ctx.query.get("rom_id"));
  const deviceId = (ctx.query.get("device_id") ?? "").trim();
  const startAfter = timeParam(ctx.query.get("start_after"));
  const endBefore = timeParam(ctx.query.get("end_before"));
  if (startAfter === "invalid" || endBefore === "invalid") return error(422, "start_after and end_before must be ISO 8601 times");
  const limit = intParam(ctx.query.get("limit")) ?? DEFAULT_LIMIT;
  const offset = intParam(ctx.query.get("offset")) ?? 0;

  const found = await new PlaySessionStore(ctx.host.kv, ctx.viewer).list({
    ...(romId !== null ? { romId } : {}),
    ...(deviceId !== "" ? { deviceId } : {}),
    ...(startAfter !== null ? { startAfter } : {}),
    ...(endBefore !== null ? { endBefore } : {}),
  });
  // RomM ignores `limit` when either time filter is set and returns every match after `offset`.
  const timed = startAfter !== null || endBefore !== null;
  const page = timed ? found.slice(offset) : found.slice(offset, offset + Math.max(0, limit));
  return json(200, page.map((session) => sessionPayload(session, ctx.viewer.userId)));
}

/** `DELETE /api/play-sessions/{id}` */
export async function deletePlaySession(ctx: Context, id: number): Promise<Response> {
  if (!(await new PlaySessionStore(ctx.host.kv, ctx.viewer).remove(id))) return error(404, `Play session ${id} not found`);
  return noContent();
}

/** `POST /api/activity/heartbeat` — this device is playing this game now. */
export async function activityHeartbeat(ctx: Context): Promise<Response> {
  const body = parseObject(ctx.body);
  if (body === null) return error(422, "the request body must be a JSON object");
  const romId = body.rom_id;
  const deviceId = typeof body.device_id === "string" ? body.device_id.trim() : "";
  if (typeof romId !== "number" || !Number.isSafeInteger(romId) || romId < 1) return error(422, "rom_id must be a positive integer");
  if (deviceId === "" || deviceId.length > 255) return error(422, "device_id must be 1 to 255 characters");

  // Argosy re-registers its device on exactly this wording (`RomMActivityReporter.isDeviceNotFound`).
  const device = await new DeviceStore(ctx.host.kv, ctx.viewer).get(deviceId);
  if (!device) return error(404, `Device ${deviceId} not found for this user`);
  const game = await ctx.catalogue.item(romId);
  if (!game) return error(404, `ROM ${romId} not found`);

  const activity = await new ActivityStore(ctx.host.kv, ctx.viewer).beat(
    { deviceId, romId, deviceType: device.client || "unknown", viewerName: viewerNameOf(ctx.headers) },
    Date.now(),
  );
  await new DeviceStore(ctx.host.kv, ctx.viewer).seen(deviceId);
  return json(200, activityPayload(activity, game.title || game.fsName, game.platformSlug));
}

/** `DELETE /api/activity/heartbeat?device_id=` — the device stopped playing. */
export async function clearActivity(ctx: Context): Promise<Response> {
  const deviceId = (ctx.query.get("device_id") ?? "").trim();
  if (deviceId === "") return error(422, "device_id is required");
  await new ActivityStore(ctx.host.kv, ctx.viewer).clear(deviceId);
  return noContent();
}

/** `GET /api/activity` and `GET /api/activity/rom/{id}` — who is playing what now, every viewer's. */
export async function activity(ctx: Context, romId?: number): Promise<Response> {
  const active = (await new ActivityStore(ctx.host.kv, ctx.viewer).active(Date.now())).filter((entry) => romId === undefined || entry.romId === romId);
  const out = [];
  for (const entry of active) {
    const game = await ctx.catalogue.item(entry.romId);
    // A game that left the catalogue is no longer anything to show.
    if (game) out.push(activityPayload(entry, game.title || game.fsName, game.platformSlug));
  }
  return json(200, out);
}

/** RomM's `PlaySessionSchema`. */
function sessionPayload(session: PlaySession, userId: number): Record<string, unknown> {
  return {
    id: session.id,
    user_id: userId,
    device_id: session.deviceId === "" ? null : session.deviceId,
    rom_id: session.romId,
    save_slot: session.saveSlot,
    start_time: new Date(session.start).toISOString(),
    end_time: new Date(session.end).toISOString(),
    duration_ms: session.durationMs,
    created_at: new Date(session.createdAt).toISOString(),
    updated_at: new Date(session.createdAt).toISOString(),
  };
}

/** RomM's `ActivityEntrySchema`, under its player. Covers and screenshots are optional there and left empty here. */
function activityPayload(entry: Activity, romName: string, platformSlug: string): Record<string, unknown> {
  return {
    user_id: rommUserId(entry.viewer),
    username: entry.viewerName || USERNAME,
    avatar_path: "",
    rom_id: entry.romId,
    rom_name: romName,
    rom_cover_path: "",
    screenshot_path: "",
    platform_slug: rommSlug(platformSlug),
    platform_name: displayName(platformSlug),
    device_id: entry.deviceId,
    device_type: entry.deviceType,
    started_at: new Date(entry.startedAt).toISOString(),
  };
}

/** The ids among these the catalogue holds. A catalogue that cannot answer keeps the id: unavailable is not unknown. */
async function knownRoms(ctx: Context, ids: ReadonlyArray<number | null>): Promise<Set<number>> {
  const known = new Set<number>();
  for (const id of new Set(ids)) {
    if (id === null) continue;
    try {
      if (await ctx.catalogue.item(id)) known.add(id);
    } catch {
      known.add(id);
    }
  }
  return known;
}

/** One session of a batch, or why it is refused (RomM's pydantic validation, a 422). */
function parseEntry(raw: unknown): SessionEntry | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "must be an object";
  const value = raw as Record<string, unknown>;
  const romId = value.rom_id;
  if (romId !== undefined && romId !== null && (typeof romId !== "number" || !Number.isSafeInteger(romId))) return "rom_id must be an integer";
  const saveSlot = value.save_slot;
  if (saveSlot !== undefined && saveSlot !== null && typeof saveSlot !== "string") return "save_slot must be a string";
  const start = wholeSeconds(value.start_time);
  const end = wholeSeconds(value.end_time);
  if (start === null || end === null) return "start_time and end_time must be ISO 8601 times";
  if (end <= start) return "end_time must be after start_time";
  const durationMs = value.duration_ms;
  if (typeof durationMs !== "number" || !Number.isSafeInteger(durationMs) || durationMs < 0) return "duration_ms must be a non-negative integer";
  return { romId: typeof romId === "number" ? romId : null, saveSlot: typeof saveSlot === "string" ? saveSlot : null, start, end, durationMs };
}

/** An ISO time to epoch ms, microseconds dropped as RomM drops them; a time with no zone is UTC. */
function wholeSeconds(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const ms = instantParam(raw);
  return ms === null ? null : Math.floor(ms / 1000) * 1000;
}

function timeParam(raw: string | null): number | null | "invalid" {
  if (raw === null || raw.trim() === "") return null;
  return wholeSeconds(raw) ?? "invalid";
}

function intParam(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  return Number.parseInt(raw.trim(), 10);
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text || "null");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** RomM answers these deletions `204 No Content`. */
function noContent(): Response {
  return { status: 204, headers: {}, body: "" };
}
