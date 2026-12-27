// RomM's save-sync negotiation: which saves a device should upload, download or leave alone.
//
// A port of RomM 5.4.1 (`backend/endpoints/sync/__init__.py`, `negotiate_sync`, and
// `backend/handler/sync/comparison.py`), because the client decides nothing itself: Grout v5.4.1
// starts every sync by sending its local saves and executes the plan it gets back, with no
// fallback (`saves/flow.go`, `ResolveSaveSync`). So the rules here are RomM's, not ours:
//
//   * **Saves pair on `(rom_id, slot)`, never on file name.** RomM datetime-tags a slot upload's
//     name, so a name match would miss every time. Only the newest server save per slot takes part;
//     older rows in a slot are history, not downloads.
//   * **A client save with no slot is archival** and pairs with nothing, so it is always an upload.
//     (This store gives every save a slot, so there is never a slotless server save to pair with.)
//   * **Equal hashes are identical.** Both sides are MD5 of the file (`md5.ts`), so an unchanged
//     save is a `no_op` even on a device that never synced it — and the agreement is recorded, so
//     the next negotiation has a baseline.
//   * **A device's sync mark is the baseline.** With one, a side whose timestamp moved but whose
//     hash still equals the baseline is unchanged; that is what keeps "I just uploaded this" from
//     becoming a conflict. Without one, the newer timestamp wins.
//   * **An older version the client still holds is behind, not a change** (`compare_on_channel` at
//     5.5.2). A slot's newest version is a new save, which a device that synced the one before has no
//     mark for: its last mark in the slot is the baseline. A client holding the bytes of
//     any earlier version downloads, **unless it has synced the newest as it is now**: RomM then falls
//     through to its marks, and a person who put an old save back on that device uploads it. A slot gone back
//     to an earlier version has moved on too, so a mark on that version from before does not count.
//   * **A server save the client did not list** is a download, unless this device already synced
//     that version — then the client deleted it on purpose, and it is left alone.
//
// What RomM does that this does not, and why it is safe to leave out:
//
//   * `delete` operations need a record of removed versions (`deleted_asset`), which this store does
//     not keep. Without one RomM itself plans an upload, which is what this does. Grout 5.4.1 does
//     not act on `delete` anyway (`mapOperationsToItems` logs it as unknown).
//   * "Untracked" device syncs: there is no route here that marks a save untracked, so none is.
//   * Conflict notifications over the socket and play-session ingest on complete: there is no socket,
//     and Grout sends no play sessions.

import type { KvService } from "../host.ts";
import { idIn, isQuotaError, unusedId } from "./record-keys.ts";
import type { SaveRecord } from "./saves.ts";
import type { SyncMark } from "./devices.ts";
import type { Viewer } from "./viewer.ts";

export type SyncAction = "upload" | "download" | "conflict" | "no_op" | "delete";

/** One save a client reports holding, as RomM's `ClientSaveState`. */
export interface ClientSave {
  romId: number;
  fileName: string;
  /** `null` is RomM's archival, never-paired slot. */
  slot: string | null;
  emulator: string | null;
  contentHash: string | null;
  /** Milliseconds since the epoch. */
  updatedAt: number;
}

/** One operation, in the shape RomM answers (`SyncOperationSchema`). */
export interface SyncOperation {
  action: SyncAction;
  rom_id: number;
  save_id: number | null;
  file_name: string;
  slot: string | null;
  emulator: string | null;
  reason: string;
  server_updated_at: string | null;
  server_content_hash: string | null;
}

/** A sync mark negotiation wants written: the device and server agree on a save's content. */
export interface IdenticalContent {
  saveId: number;
  contentHash: string;
  syncedAt: string;
}

export interface Plan {
  operations: SyncOperation[];
  /** Saves found identical with no baseline yet; RomM records these so the next sync has one. */
  identical: IdenticalContent[];
}

export interface PlanInput {
  clientSaves: ClientSave[];
  serverSaves: SaveRecord[];
  /** This device's sync mark per save id. */
  marks: ReadonlyMap<number, SyncMark>;
  /** When given, downloads are offered only for these ROMs plus those the client sent saves for. */
  romIds?: number[];
  /** When given, only server saves written by one of these emulators take part. */
  emulators?: string[];
  /** Offer every unlisted server save as a download, even one this device already synced. */
  restoreUnlisted?: boolean;
}

/**
 * The operations that bring a device and the server into step.
 *
 * Pure: every read is passed in and every write it wants comes back in `identical`, so the rules
 * can be tested without a store.
 */
export function planSync(input: PlanInput): Plan {
  const scope =
    input.romIds === undefined ? null : new Set([...input.romIds, ...input.clientSaves.map((save) => save.romId)]);

  // The newest save per (rom_id, slot). A save with no slot never pairs, as in RomM.
  const current = new Map<string, SaveRecord>();
  const versions = new Map<string, SaveRecord[]>();
  for (const save of input.serverSaves) {
    if (!save.slot) continue;
    if (scope !== null && !scope.has(save.romId)) continue;
    if (input.emulators !== undefined && !input.emulators.includes(save.emulator)) continue;
    const key = pairKey(save.romId, save.slot);
    versions.set(key, [...(versions.get(key) ?? []), save]);
    const held = current.get(key);
    if (held === undefined || timeOf(save.updatedAt) > timeOf(held.updatedAt)) current.set(key, save);
  }

  /** What this device synced last of the slot, whichever version: the newest may have been its newest once before. */
  const markOf = (server: SaveRecord): SyncMark | undefined => {
    return (versions.get(pairKey(server.romId, server.slot)) ?? [])
      .flatMap((version) => input.marks.get(version.id) ?? [])
      .sort((a, b) => timeOf(b.lastSynced) - timeOf(a.lastSynced))[0];
  };

  const operations: SyncOperation[] = [];
  const identical: IdenticalContent[] = [];
  const matched = new Set<number>();

  for (const client of input.clientSaves) {
    const server = client.slot === null ? undefined : current.get(pairKey(client.romId, client.slot));
    if (server === undefined) {
      operations.push({
        action: "upload",
        rom_id: client.romId,
        save_id: null,
        file_name: client.fileName,
        slot: client.slot,
        emulator: client.emulator,
        reason: "Save exists on client but not on server",
        server_updated_at: null,
        server_content_hash: null,
      });
      continue;
    }

    matched.add(server.id);
    const mark = markOf(server);
    const older = (versions.get(pairKey(server.romId, server.slot)) ?? []).filter((version) => version !== server);
    const own = input.marks.get(server.id);
    const holdsNewest = own !== undefined && timeOf(own.lastSynced) >= timeOf(server.updatedAt);
    if (!holdsNewest && client.contentHash !== server.contentHash && older.some((version) => version.contentHash === client.contentHash)) {
      operations.push(serverOperation("download", server, "The slot moved on from the client's version"));
      continue;
    }
    const result = compareSaveState({
      clientHash: client.contentHash,
      clientUpdatedAt: client.updatedAt,
      serverHash: server.contentHash || null,
      serverUpdatedAt: timeOf(server.updatedAt),
      lastSyncedAt: mark === undefined ? null : timeOf(mark.lastSynced),
      lastSyncHash: mark?.lastSyncHash ?? null,
      lastSyncServerHash: mark?.lastSyncServerHash ?? null,
    });
    if (result.action === "no_op" && client.contentHash !== null && client.contentHash === server.contentHash) {
      // RomM's `record_identical_content`: skip the write when the baseline already says so.
      const known = holdsNewest && mark?.lastSyncHash === server.contentHash && mark?.lastSyncServerHash === server.contentHash;
      if (!known) identical.push({ saveId: server.id, contentHash: server.contentHash, syncedAt: server.updatedAt });
    }
    operations.push(serverOperation(result.action, server, result.reason));
  }

  // Current server saves the client did not mention.
  for (const server of current.values()) {
    if (matched.has(server.id)) continue;
    const mark = markOf(server);
    if (mark !== undefined) {
      // Synced before and unchanged since: the client deleted it, on purpose.
      if (timeOf(server.updatedAt) <= timeOf(mark.lastSynced) && !input.restoreUnlisted) continue;
      operations.push(
        serverOperation("download", server, "Server save updated since last sync, not present on client"),
      );
    } else {
      operations.push(serverOperation("download", server, "Save exists on server but not on client"));
    }
  }

  return { operations, identical };
}

/** RomM's `compare_save_state`, less removed-version tracking (see the note at the top). */
export function compareSaveState(input: {
  clientHash: string | null;
  clientUpdatedAt: number;
  serverHash: string | null;
  serverUpdatedAt: number;
  lastSyncedAt: number | null;
  lastSyncHash: string | null;
  lastSyncServerHash: string | null;
}): { action: SyncAction; reason: string } {
  const { clientHash, serverHash } = input;
  if (clientHash && serverHash && clientHash === serverHash) return { action: "no_op", reason: "Content is identical" };

  if (input.lastSyncedAt !== null) {
    // A baseline match proves a side is unchanged; a mismatch proves nothing, so a baseline can
    // only ever remove a conflict, never create one.
    const clientUnchanged = Boolean(clientHash && input.lastSyncHash && clientHash === input.lastSyncHash);
    const serverUnchanged = Boolean(serverHash && input.lastSyncServerHash && serverHash === input.lastSyncServerHash);
    const clientChanged = input.clientUpdatedAt > input.lastSyncedAt && !clientUnchanged;
    const serverChanged = input.serverUpdatedAt > input.lastSyncedAt && !serverUnchanged;
    if (clientChanged && serverChanged) return { action: "conflict", reason: "Both sides changed since last sync" };
    if (clientChanged) return { action: "upload", reason: "Client save is newer than last sync" };
    if (serverChanged) return { action: "download", reason: "Server save is newer than last sync" };
    return { action: "no_op", reason: "No changes since last sync" };
  }

  if (input.clientUpdatedAt > input.serverUpdatedAt) {
    return { action: "upload", reason: "Client save is newer (no sync history)" };
  }
  if (input.serverUpdatedAt > input.clientUpdatedAt) {
    return { action: "download", reason: "Server save is newer (no sync history)" };
  }
  if (clientHash !== serverHash) return { action: "conflict", reason: "Same timestamp but different content" };
  return { action: "no_op", reason: "Saves appear identical" };
}

function serverOperation(action: SyncAction, server: SaveRecord, reason: string): SyncOperation {
  return {
    action,
    rom_id: server.romId,
    save_id: server.id,
    file_name: server.fileName,
    slot: server.slot,
    emulator: server.emulator || null,
    reason,
    server_updated_at: server.updatedAt,
    server_content_hash: server.contentHash || null,
  };
}

function pairKey(romId: number, slot: string): string {
  return `${romId}\u0000${slot}`;
}

/**
 * A timestamp as milliseconds, or `NaN`.
 *
 * Go marshals `time.Time` with up to nine fractional digits and a numeric offset
 * (`2026-11-20T10:00:00.123456789+13:00`), which not every `Date.parse` accepts, so the fraction is
 * cut to milliseconds first. A time with no zone is UTC, as RomM's `to_utc` reads a naive one.
 */
export function timeOf(value: string): number {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/i.exec(value.trim());
  if (match === null) return Number.NaN;
  const fraction = (match[3] ?? "").slice(0, 3).padEnd(3, "0");
  let zone = (match[4] ?? "Z").toUpperCase();
  if (zone !== "Z" && !zone.includes(":")) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
  return Date.parse(`${match[1]}T${match[2]}.${fraction}${zone}`);
}

// --- Sessions ---------------------------------------------------------------------------------

/** RomM's `SyncSessionStatus` values, spelled as it serialises them. */
export type SessionStatus = "PENDING" | "IN_PROGRESS" | "COMPLETED" | "FAILED" | "CANCELLED";

export interface SyncSession {
  id: number;
  deviceId: string;
  status: SessionStatus;
  initiatedAt: string;
  completedAt: string | null;
  operationsPlanned: number;
  operationsCompleted: number;
  operationsFailed: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * How many sessions are kept for one viewer, every device's together.
 *
 * A session is a record of one negotiation, and RomM expires unclosed ones on a schedule. Here they
 * share the plugin's 10,000-key KV budget with saves and the catalogue, and a device negotiates on every
 * launch, so opening one drops the oldest past this. A client completes its session seconds after
 * negotiating, so a window this size is never the reason a completion finds nothing.
 */
export const MAX_SESSIONS = 100;

/**
 * `<viewer>:<when it opened, in milliseconds>:<id>`, so a listing, which is sorted, has the oldest first
 * (ADR-0118). Two viewers may hold one device id (`DeviceStore`), so the device does not say whose it is.
 */
const SESSION_PREFIX = "sync:v2:session:";

/** Digits of a time in a key: enough until the year 2286. */
const TIME_DIGITS = 13;

export class SyncStoreFull extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncStoreFull";
  }
}

/** One viewer's sync sessions: another viewer's is not there. */
export class SyncSessionStore {
  private readonly kv: KvService;
  private readonly own: string;

  constructor(kv: KvService, viewer: Viewer) {
    this.kv = kv;
    this.own = `${SESSION_PREFIX}${viewer.id}:`;
  }

  /** Open a session for a negotiation that planned `operationsPlanned` actionable operations. */
  async open(deviceId: string, operationsPlanned: number, now: Date = new Date()): Promise<SyncSession> {
    const at = now.toISOString();
    const everyones = await this.kv.list(SESSION_PREFIX);
    const held = everyones.filter((key) => key.startsWith(this.own));
    const session: SyncSession = {
      id: unusedId(everyones),
      deviceId,
      // RomM creates the session PENDING and moves it to IN_PROGRESS in the same request.
      status: "IN_PROGRESS",
      initiatedAt: at,
      completedAt: null,
      operationsPlanned,
      operationsCompleted: 0,
      operationsFailed: 0,
      createdAt: at,
      updatedAt: at,
    };
    await this.write(`${this.own}${String(now.getTime()).padStart(TIME_DIGITS, "0")}:${session.id}`, session);
    for (const key of held.slice(0, Math.max(0, held.length + 1 - MAX_SESSIONS))) await this.kv.delete(key);
    return session;
  }

  async get(id: number): Promise<SyncSession | null> {
    const key = await this.keyOf(id);
    return key === null ? null : await this.read(key);
  }

  /** Newest first, optionally for one device. */
  async list(deviceId?: string): Promise<SyncSession[]> {
    const out: SyncSession[] = [];
    for (const key of (await this.kv.list(this.own)).reverse()) {
      const session = await this.read(key);
      if (session !== null && (deviceId === undefined || session.deviceId === deviceId)) out.push(session);
    }
    return out;
  }

  /**
   * Close a session with the client's counts.
   *
   * Returns `null` when the session is already closed, as RomM's `complete_session` does — a
   * completion is accepted once.
   */
  async complete(
    id: number,
    counts: { completed: number; failed: number },
    now: Date = new Date(),
  ): Promise<SyncSession | null> {
    const key = await this.keyOf(id);
    const found = key === null ? null : await this.read(key);
    if (key === null || found === null) return null;
    if (found.status !== "PENDING" && found.status !== "IN_PROGRESS") return null;
    const at = now.toISOString();
    const completed: SyncSession = {
      ...found,
      status: "COMPLETED",
      completedAt: at,
      operationsCompleted: counts.completed,
      operationsFailed: counts.failed,
      updatedAt: at,
    };
    await this.write(key, completed);
    return completed;
  }

  private async keyOf(id: number): Promise<string | null> {
    return (await this.kv.list(this.own)).find((key) => idIn(key) === id) ?? null;
  }

  private async read(key: string): Promise<SyncSession | null> {
    const raw = await this.kv.get(key);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      return isSession(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * Write a session. A negotiation that cannot record its own is refused with what Ether's store holds
   * rather than failing half-way: nothing about the device's saves has changed yet, so the client can
   * simply try again later.
   */
  private async write(key: string, session: SyncSession): Promise<void> {
    try {
      await this.kv.put(key, JSON.stringify(session));
    } catch (caught) {
      if (!isQuotaError(caught)) throw caught;
      const usage = await this.kv.usage();
      throw new SyncStoreFull(
        `the plugin's storage is full: Ether's store holds ${usage.bytes} of ${usage.quotaBytes} bytes and ` +
          `${usage.keys} of ${usage.quotaKeys} keys. Delete a save to make room.`,
      );
    }
  }
}

function isSession(value: unknown): value is SyncSession {
  if (!value || typeof value !== "object") return false;
  const session = value as Partial<SyncSession>;
  return typeof session.id === "number" && typeof session.deviceId === "string" && typeof session.status === "string";
}
