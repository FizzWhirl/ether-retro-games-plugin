// Play sessions and "now playing", kept in KV.
//
// **Play sessions** are what a client reports after a game ends: which game, when, and for how long.
// Argosy uploads its own and pulls every other device's back to total play time across devices
// (`PlaySessionPull`), deduplicating by the id this store answers. RomM keys a session on (user,
// device, rom, start) (`handler/play_session_handler.py`, `find_existing`), so the id here is a hash of
// that key: a resend is recognised as a duplicate without an index, and two instances that record the
// same session at once write the same id.
//
// **Each viewer's own** (ADR-0085): RomM lists and deletes a user's own sessions, so they are filed
// under the viewer whose request recorded them, and another viewer's id answers not-found. The id
// hashes the viewer too, so two viewers' plays on no device are two sessions.
//
// They live in **one key per device of a viewer**, the newest {@link MAX_SESSIONS_PER_DEVICE} kept. Sessions
// accumulate for as long as a device is used, and the plugin's KV budget (10,000 keys, 50 MiB) is
// shared with saves and the catalogue: a key per session would spend it, and a key per device is
// written only by that device, one upload at a time.
//
// **"Now playing"** is a heartbeat a client repeats while a game runs. RomM holds it for 90 seconds in
// Redis (`ACTIVITY_TTL`); here it is one key per viewer's device carrying its own expiry, read past
// once stale. RomM lists every user's (`get_all_activity`), so every viewer sees every entry, each
// under its player's id and name; only the player writes or clears their own.

import type { KvService } from "../host.ts";
import type { Viewer } from "./viewer.ts";
import { currentIds } from "../sources/former-ids.ts";

/** How many sessions one device keeps: years of play at a few sessions a day, about 1 MB. */
export const MAX_SESSIONS_PER_DEVICE = 5_000;

/** How long a heartbeat says a device is playing: RomM's `ACTIVITY_TTL`. */
export const ACTIVITY_TTL_MS = 90_000;

/** RomM refuses a session ending further ahead than this (`max_future_minutes`). */
export const MAX_FUTURE_MS = 5 * 60_000;

// v2: under the viewer, `play:v2:<viewer>:<device>` and `activity:v2:<viewer>:<device>` (ADR-0085).
const SESSIONS_PREFIX = "play:v2:";
const ACTIVITY_PREFIX = "activity:v2:";

/** One recorded play, times in epoch milliseconds (whole seconds, as RomM truncates them). */
export interface PlaySession {
  id: number;
  /** The device it was played on; "" when the client named no registered device. */
  deviceId: string;
  romId: number | null;
  saveSlot: string | null;
  start: number;
  end: number;
  durationMs: number;
  createdAt: number;
}

export interface SessionEntry {
  romId: number | null;
  saveSlot: string | null;
  start: number;
  end: number;
  durationMs: number;
}

export type IngestResult =
  | { index: number; status: "created"; id: number }
  | { index: number; status: "duplicate"; id: number }
  | { index: number; status: "error"; detail: string };

export interface SessionFilter {
  romId?: number;
  deviceId?: string;
  /** Sessions that started at or after this time. */
  startAfter?: number;
  /** Sessions that started at or before this time. */
  endBefore?: number;
}

/**
 * The id of a session: a positive 31-bit hash of RomM's dedup key (user, device, rom, start).
 *
 * FNV-1a, so the same session always gets the same id; a collision would need two sessions in one
 * library to hash alike, and would read as a duplicate of the earlier one.
 */
export function sessionId(viewer: string, deviceId: string, romId: number | null, start: number): number {
  const key = `${viewer}\u0000${deviceId}\u0000${romId ?? ""}\u0000${start}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash & 0x7fffffff) || 1;
}

/** One viewer's sessions. */
export class PlaySessionStore {
  private readonly kv: KvService;
  private readonly viewer: string;
  private readonly prefix: string;

  constructor(kv: KvService, viewer: Viewer) {
    this.kv = kv;
    this.viewer = viewer.id;
    this.prefix = `${SESSIONS_PREFIX}${this.viewer}:`;
  }

  /**
   * Record a batch from one device, answering one result per entry in order: `created` with its id,
   * `duplicate` (already held, or repeated in the batch) with the id it has, or `error` for an entry
   * that ends too far in the future. Validation of the entries' shapes is the route's.
   */
  async ingest(deviceId: string, entries: readonly SessionEntry[], now: number): Promise<IngestResult[]> {
    const held = await this.read(deviceId);
    const known = new Set(held.map((session) => session.id));
    const results: IngestResult[] = [];
    const added: PlaySession[] = [];
    entries.forEach((entry, index) => {
      if (entry.end > now + MAX_FUTURE_MS) {
        results.push({ index, status: "error", detail: "end_time is too far in the future" });
        return;
      }
      const id = sessionId(this.viewer, deviceId, entry.romId, entry.start);
      if (known.has(id)) {
        results.push({ index, status: "duplicate", id });
        return;
      }
      known.add(id);
      added.push({ id, deviceId, ...entry, createdAt: now });
      results.push({ index, status: "created", id });
    });
    if (added.length > 0) {
      // Oldest first on disk, so the cap drops the oldest.
      const all = [...held, ...added].sort((a, b) => a.start - b.start);
      await this.write(deviceId, all.slice(-MAX_SESSIONS_PER_DEVICE));
    }
    return results;
  }

  /** Every session matching the filter, newest start first (RomM orders by `start_time` descending). */
  async list(filter: SessionFilter): Promise<PlaySession[]> {
    const devices = filter.deviceId !== undefined ? [filter.deviceId] : await this.devices();
    const romId = filter.romId === undefined ? undefined : (await currentIds(this.kv)).of(filter.romId);
    const out: PlaySession[] = [];
    for (const deviceId of devices) {
      for (const session of await this.read(deviceId)) {
        if (romId !== undefined && session.romId !== romId) continue;
        if (filter.startAfter !== undefined && session.start < filter.startAfter) continue;
        if (filter.endBefore !== undefined && session.start > filter.endBefore) continue;
        out.push(session);
      }
    }
    return out.sort((a, b) => b.start - a.start || b.id - a.id);
  }

  /** Remove one session by id, whichever device holds it. */
  async remove(id: number): Promise<boolean> {
    for (const deviceId of await this.devices()) {
      const held = await this.read(deviceId);
      const kept = held.filter((session) => session.id !== id);
      if (kept.length === held.length) continue;
      await this.write(deviceId, kept);
      return true;
    }
    return false;
  }

  private async devices(): Promise<string[]> {
    const keys = await this.kv.list(this.prefix);
    return keys.map((key) => decodeURIComponent(key.slice(this.prefix.length)));
  }

  private async read(deviceId: string): Promise<PlaySession[]> {
    const raw = await this.kv.get(this.prefix + encodeURIComponent(deviceId));
    if (!raw) return [];
    try {
      const rows: unknown = JSON.parse(raw);
      if (!Array.isArray(rows)) return [];
      const ids = await currentIds(this.kv);
      return rows
        .map((row) => fromRow(deviceId, row))
        .filter((row): row is PlaySession => row !== null)
        .map((session) => (session.romId === null ? session : { ...session, romId: ids.of(session.romId) }));
    } catch {
      return [];
    }
  }

  private async write(deviceId: string, sessions: readonly PlaySession[]): Promise<void> {
    const key = this.prefix + encodeURIComponent(deviceId);
    if (sessions.length === 0) {
      await this.kv.delete(key);
      return;
    }
    // Rows, not objects: a device's 5,000 sessions are about 330 KB this way rather than twice that.
    await this.kv.put(key, JSON.stringify(sessions.map((s) => [s.id, s.romId, s.saveSlot, s.start, s.end, s.durationMs, s.createdAt])));
  }
}

function fromRow(deviceId: string, row: unknown): PlaySession | null {
  if (!Array.isArray(row) || row.length < 7) return null;
  const [id, romId, saveSlot, start, end, durationMs, createdAt] = row as unknown[];
  if (typeof id !== "number" || typeof start !== "number" || typeof end !== "number" || typeof durationMs !== "number") return null;
  return {
    id,
    deviceId,
    romId: typeof romId === "number" ? romId : null,
    saveSlot: typeof saveSlot === "string" ? saveSlot : null,
    start,
    end,
    durationMs,
    createdAt: typeof createdAt === "number" ? createdAt : start,
  };
}

/** One device's "now playing". */
export interface Activity {
  /** The viewer playing: the key's, never a stored field. */
  viewer: string;
  /** The name Ether gave the viewer when they last heartbeat, or "". */
  viewerName: string;
  deviceId: string;
  romId: number;
  deviceType: string;
  /** When this run of heartbeats began: kept across heartbeats for the same game, as RomM does. */
  startedAt: number;
  expiresAt: number;
}

/**
 * "Now playing": a viewer writes and clears only their own devices' entries, and every viewer reads
 * every entry, as RomM's `get_all_activity` answers every user's.
 */
export class ActivityStore {
  private readonly kv: KvService;
  private readonly viewer: string;

  constructor(kv: KvService, viewer: Viewer) {
    this.kv = kv;
    this.viewer = viewer.id;
  }

  /** A heartbeat: this viewer's device is playing this game now. */
  async beat(input: { deviceId: string; romId: number; deviceType: string; viewerName: string }, now: number): Promise<Activity> {
    const previous = await this.get(input.deviceId, now);
    const activity: Activity = {
      ...input,
      viewer: this.viewer,
      startedAt: previous !== null && previous.romId === input.romId ? previous.startedAt : now,
      expiresAt: now + ACTIVITY_TTL_MS,
    };
    const { viewer: _viewer, ...stored } = activity;
    await this.kv.put(this.key(input.deviceId), JSON.stringify(stored));
    return activity;
  }

  /** This viewer's device stopped playing. */
  async clear(deviceId: string): Promise<void> {
    await this.kv.delete(this.key(deviceId));
  }

  /** Every viewer's device playing now. A stale entry is skipped, and dropped once read past. */
  async active(now: number): Promise<Activity[]> {
    const out: Activity[] = [];
    for (const key of await this.kv.list(ACTIVITY_PREFIX)) {
      const viewer = key.slice(ACTIVITY_PREFIX.length).split(":")[0] ?? "";
      const found = parseActivity(viewer, await this.kv.get(key));
      if (found !== null && found.expiresAt > now) out.push(found);
      else await this.kv.delete(key);
    }
    return out.sort((a, b) => b.startedAt - a.startedAt);
  }

  private async get(deviceId: string, now: number): Promise<Activity | null> {
    const found = parseActivity(this.viewer, await this.kv.get(this.key(deviceId)));
    return found !== null && found.expiresAt > now ? found : null;
  }

  private key(deviceId: string): string {
    return `${ACTIVITY_PREFIX}${this.viewer}:${encodeURIComponent(deviceId)}`;
  }
}

function parseActivity(viewer: string, raw: string | null | undefined): Activity | null {
  if (!raw || viewer === "") return null;
  try {
    const value = JSON.parse(raw) as Partial<Activity>;
    if (typeof value.deviceId !== "string" || typeof value.romId !== "number" || typeof value.startedAt !== "number" || typeof value.expiresAt !== "number") return null;
    return {
      viewer,
      viewerName: typeof value.viewerName === "string" ? value.viewerName : "",
      deviceId: value.deviceId,
      romId: value.romId,
      deviceType: typeof value.deviceType === "string" ? value.deviceType : "unknown",
      startedAt: value.startedAt,
      expiresAt: value.expiresAt,
    };
  } catch {
    return null;
  }
}
