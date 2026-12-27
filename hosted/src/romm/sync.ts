// The RomM sync routes: negotiate a plan, then close the session it opened.
//
// Grout v5.4.1 calls these on every save sync and has no fallback (`saves/flow.go`,
// `ResolveSaveSync`), so without them its sync failed with a 404 even though every save route
// worked. The rules are in `intake/sync.ts`; this file is the wire: RomM 5.4.1's request and
// response shapes (`backend/endpoints/sync/__init__.py`, `backend/endpoints/responses/sync.py`) and
// its status codes for a missing device, a device with sync off, and a session closed twice.

import { saveStore } from "../intake/keepsakes.ts";
import { DeviceStore } from "../intake/devices.ts";
import {
  planSync,
  SyncSessionStore,
  SyncStoreFull,
  timeOf,
  type ClientSave,
  type SyncSession,
} from "../intake/sync.ts";
import { error, json, type Response } from "../http.ts";
import type { Context } from "./routes.ts";
import { currentIds } from "../sources/former-ids.ts";

/**
 * `POST /api/sync/negotiate` — the client's saves in, the operations to perform out.
 *
 * The session is opened only once the plan is known, so a refused request (bad body, unknown
 * device) leaves nothing behind; RomM opens it first, but the client cannot tell the difference.
 */
export async function negotiate(ctx: Context): Promise<Response> {
  const body = parseBody(ctx.body);
  if (body === null) return error(422, "the request body must be a JSON object");

  const deviceId = typeof body.device_id === "string" ? body.device_id.trim() : "";
  if (!deviceId) {
    return error(
      400,
      "device_id is required (either in the request payload or implicit via a device-bound client token)",
    );
  }

  const parsed = parseClientSaves(body.saves);
  if (typeof parsed === "string") return error(422, parsed);

  const romIds = body.rom_ids === undefined || body.rom_ids === null ? undefined : intList(body.rom_ids);
  if (romIds === null) return error(422, "rom_ids must be a list of integers");
  const emulators =
    body.emulators === undefined || body.emulators === null ? undefined : stringList(body.emulators);
  if (emulators === null) return error(422, "emulators must be a list of strings");

  const devices = new DeviceStore(ctx.host.kv, ctx.viewer);
  const device = await devices.active(deviceId);
  if (!device) return error(404, `Device with ID ${deviceId} not found`);
  if (!device.syncEnabled) return error(400, "Sync is disabled for this device");

  const serverSaves = await saveStore(ctx.host, ctx.viewer).list();
  const marks = await devices.marksOf(device.id, serverSaves);

  // A device may still hold a game under an id it had (ADR-0112): paired by the current one, answered by its own.
  const ids = await currentIds(ctx.host.kv);
  const own = new Map([...(romIds ?? []), ...parsed.map((save) => save.romId)].map((id) => [ids.of(id), id]));
  const plan = planSync({
    clientSaves: parsed.map((save) => ({ ...save, romId: ids.of(save.romId) })),
    serverSaves,
    marks,
    ...(romIds === undefined ? {} : { romIds: romIds.map((id) => ids.of(id)) }),
    ...(emulators === undefined ? {} : { emulators }),
    restoreUnlisted: body.restore_unlisted === true,
  });

  const counts = { upload: 0, download: 0, conflict: 0, no_op: 0, delete: 0 };
  for (const op of plan.operations) counts[op.action] += 1;

  let session: SyncSession;
  try {
    session = await new SyncSessionStore(ctx.host.kv, ctx.viewer).open(device.id, plan.operations.length - counts.no_op);
  } catch (caught) {
    if (caught instanceof SyncStoreFull) return error(507, caught.message);
    throw caught;
  }

  // Both sides hold the same bytes: record it, so the next negotiation has a baseline. After the
  // session, so a store too full for a session writes nothing at all.
  for (const same of plan.identical) {
    await devices.markBeside(same.saveId, device.id, {
      syncedAt: same.syncedAt,
      clientHash: same.contentHash,
      serverHash: same.contentHash,
    });
  }

  return json(200, {
    session_id: session.id,
    operations: plan.operations.map((op) => ({ ...op, rom_id: own.get(op.rom_id) ?? op.rom_id })),
    total_upload: counts.upload,
    total_download: counts.download,
    total_conflict: counts.conflict,
    total_no_op: counts.no_op,
    total_delete: counts.delete,
  });
}

/** `POST /api/sync/sessions/{id}/complete` — the client reports what it did. */
export async function completeSession(ctx: Context, id: number): Promise<Response> {
  const body = parseBody(ctx.body || "{}");
  if (body === null) return error(422, "the request body must be a JSON object");
  const completed = count(body.operations_completed);
  const failed = count(body.operations_failed);
  if (completed === null || failed === null) {
    return error(422, "operations_completed and operations_failed must be non-negative integers");
  }

  const store = new SyncSessionStore(ctx.host.kv, ctx.viewer);
  const found = await store.get(id);
  if (!found) return error(404, `Sync session with ID ${id} not found`);

  let closed: SyncSession | null;
  try {
    closed = await store.complete(id, { completed, failed });
  } catch (caught) {
    if (caught instanceof SyncStoreFull) return error(507, caught.message);
    throw caught;
  }
  if (closed === null) return error(400, `Session is already ${found.status}`);
  // Grout sends no play sessions; there is nothing here to ingest them into.
  return json(200, { session: sessionPayload(closed, ctx.viewer.userId), play_session_ingest: null });
}

/** `GET /api/sync/sessions` — the viewer's recent sessions, newest first. */
export async function sessions(ctx: Context): Promise<Response> {
  const deviceId = (ctx.query.get("device_id") ?? "").trim();
  const all = await new SyncSessionStore(ctx.host.kv, ctx.viewer).list(deviceId || undefined);
  return json(200, all.map((entry) => sessionPayload(entry, ctx.viewer.userId)));
}

/** `GET /api/sync/sessions/{id}` */
export async function session(ctx: Context, id: number): Promise<Response> {
  const found = await new SyncSessionStore(ctx.host.kv, ctx.viewer).get(id);
  if (!found) return error(404, `Sync session with ID ${id} not found`);
  return json(200, sessionPayload(found, ctx.viewer.userId));
}

/** RomM's `SyncSessionSchema`. */
function sessionPayload(session: SyncSession, userId: number): Record<string, unknown> {
  return {
    id: session.id,
    device_id: session.deviceId,
    user_id: userId,
    status: session.status,
    initiated_at: session.initiatedAt,
    completed_at: session.completedAt,
    operations_planned: session.operationsPlanned,
    operations_completed: session.operationsCompleted,
    operations_failed: session.operationsFailed,
    error_message: null,
    created_at: session.createdAt,
    updated_at: session.updatedAt,
  };
}

function parseBody(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw || "null") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The client's saves, or why they cannot be read.
 *
 * Strict where RomM's model is strict (`rom_id`, `file_name`, `updated_at`, `file_size_bytes` are
 * required) and a 422 that names the entry, because a save silently dropped from the list reads as
 * "the client does not have it" and plans a download over the client's own copy.
 */
function parseClientSaves(value: unknown): ClientSave[] | string {
  if (!Array.isArray(value)) return "saves must be a list";
  const out: ClientSave[] = [];
  for (const [index, entry] of value.entries()) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return `saves[${index}] must be an object`;
    const save = entry as Record<string, unknown>;
    const romId = save.rom_id;
    if (typeof romId !== "number" || !Number.isInteger(romId)) return `saves[${index}].rom_id must be an integer`;
    if (typeof save.file_name !== "string") return `saves[${index}].file_name must be a string`;
    if (typeof save.updated_at !== "string") return `saves[${index}].updated_at must be a timestamp`;
    const updatedAt = timeOf(save.updated_at);
    if (Number.isNaN(updatedAt)) return `saves[${index}].updated_at is not a timestamp: ${save.updated_at}`;
    if (typeof save.file_size_bytes !== "number" || !Number.isInteger(save.file_size_bytes)) {
      return `saves[${index}].file_size_bytes must be an integer`;
    }
    out.push({
      romId,
      fileName: save.file_name,
      slot: optionalString(save.slot),
      emulator: optionalString(save.emulator),
      contentHash: optionalString(save.content_hash)?.toLowerCase() ?? null,
      updatedAt,
    });
  }
  return out;
}

/** A string field RomM declares `str | None`; an empty string is treated as absent, as Go's `omitempty` sends it. */
function optionalString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function intList(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((entry) => typeof entry === "number" && Number.isInteger(entry)) ? (value as number[]) : null;
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((entry) => typeof entry === "string") ? (value as string[]) : null;
}

function count(value: unknown): number | null {
  if (value === undefined || value === null) return 0;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}
