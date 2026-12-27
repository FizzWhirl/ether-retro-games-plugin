// `PUT /api/roms/{id}/props` — the user's rating, difficulty, completion, status and flags for a
// game, over `intake/rom-user.ts`.
//
// RomM's `update_rom_user` (`endpoints/roms/__init__.py`, read at `f3ea3e498`): the body is
// `RomUserData`, every field optional, and only the fields sent change. `update_last_played` sets
// the last played time to now and `remove_last_played` clears it; both at once is a 400. The answer
// is the row as stored (`RomUserSchema`). Argosy sends one field per request, the one changed on
// the device (`SyncCoordinator.processProperty`).
//
// `pinned_media` is the media a RomM page shows first: a list of keys such as `file:12`, at most 100,
// each at most 1,024 characters, kept in order with repeats dropped; `null` restores the default.
// No client of this adapter reads it, and it is kept so a client that sets it reads it back.

import {
  PINNED_MEDIA_KEY_MAX_LENGTH,
  PINNED_MEDIA_KEY_PATTERN,
  PINNED_MEDIA_MAX_ITEMS,
  RomUserStore,
  isStatus,
  type RomUserChange,
} from "../intake/rom-user.ts";
import { error, json, type Response } from "../http.ts";
import { romUserPayload } from "./payload.ts";
import type { Context } from "./routes.ts";

export async function updateRomUser(ctx: Context, id: number): Promise<Response> {
  let body: unknown;
  try {
    body = JSON.parse(ctx.body || "{}");
  } catch {
    return error(422, "the request body must be a JSON object");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return error(422, "the request body must be a JSON object");
  const change = parseChange(body as Record<string, unknown>);
  if (typeof change === "string") return error(422, change);

  const update = flag(ctx.query.get("update_last_played"));
  const remove = flag(ctx.query.get("remove_last_played"));
  if (update === "invalid" || remove === "invalid") return error(422, "update_last_played and remove_last_played must be booleans");
  if (update && remove) return error(400, "update_last_played and remove_last_played are mutually exclusive.");

  if (!(await ctx.catalogue.item(id))) return error(404, `ROM with ID ${id} not found`);

  const now = Date.now();
  if (update) change.lastPlayed = now;
  else if (remove) change.lastPlayed = null;
  return json(200, romUserPayload(await new RomUserStore(ctx.host.kv, ctx.viewer).update(id, change, now), ctx.viewer.userId, now));
}

/** `RomUserData`, or why it is refused (RomM's pydantic validation, a 422). A `null` leaves a field as it is, except `status` and `pinned_media`, which it clears. */
function parseChange(body: Record<string, unknown>): RomUserChange | string {
  const change: RomUserChange = {};
  for (const [key, field] of [
    ["is_main_sibling", "isMainSibling"],
    ["backlogged", "backlogged"],
    ["now_playing", "nowPlaying"],
    ["hidden", "hidden"],
  ] as const) {
    const value = body[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "boolean") return `${key} must be a boolean`;
    change[field] = value;
  }
  for (const [key, field, max] of [
    ["rating", "rating", 10],
    ["difficulty", "difficulty", 10],
    ["completion", "completion", 100],
  ] as const) {
    const value = body[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) return `${key} must be an integer from 0 to ${max}`;
    change[field] = value;
  }
  if ("status" in body) {
    const status = body.status;
    if (status !== null && !isStatus(status)) return "status must be one of incomplete, finished, completed_100, retired, never_playing";
    change.status = status;
  }
  if ("pinned_media" in body) {
    const pinned = body.pinned_media;
    if (pinned === null) change.pinnedMedia = null;
    else {
      if (!Array.isArray(pinned) || pinned.length > PINNED_MEDIA_MAX_ITEMS) return `pinned_media must be a list of at most ${PINNED_MEDIA_MAX_ITEMS} media keys`;
      for (const key of pinned) {
        if (typeof key !== "string" || key.length > PINNED_MEDIA_KEY_MAX_LENGTH || !PINNED_MEDIA_KEY_PATTERN.test(key)) {
          return "each pinned_media key must name scraped, file, screenshot or artwork media, such as file:12";
        }
      }
      change.pinnedMedia = [...new Set(pinned as string[])];
    }
  }
  return change;
}

/** A FastAPI boolean query: absent is false. */
function flag(raw: string | null): boolean | "invalid" {
  if (raw === null) return false;
  const value = raw.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(value)) return true;
  if (["false", "0", "no", "off"].includes(value)) return false;
  return "invalid";
}
