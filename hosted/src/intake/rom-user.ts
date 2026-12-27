// A viewer's own data for a game — RomM's `rom_user`: rating, difficulty, completion, status, the
// backlog and "now playing" flags, and when it was last played. Kept in KV, one key per game the
// viewer has touched, under that viewer (ADR-0085): another viewer sees the game untouched.
//
// Argosy reads it from every game in a library sync and from a game's detail, and applies it whole
// unless a change made on the device is still unsent (`RomMLibrarySyncService.applyRomUserProperties`,
// `RomMUserPropertyService.refreshUserProps`). It writes one field at a time through
// `PUT /api/roms/{id}/props`. So this store is what carries a rating or a status from one device to
// another, and what a finished play session moves on.
//
// RomM's rules, read at `f3ea3e498` (`endpoints/roms/__init__.py` `update_rom_user`,
// `handler/play_session_handler.py` `_apply_play_to_rom_user`, `models/rom.py` `RomUserStatus`):
// a field the request leaves out is left alone, and a play moves state only when it ended after
// the last one recorded.
//
// **A key per game**, not one for the library: a props write and a session upload for different
// games run in different plugin instances at once, and one shared value would lose one of them. The
// keys are few — only games someone rated, set a status on or played.

import type { KvService } from "../host.ts";
import { currentIds } from "../sources/former-ids.ts";
import type { Viewer } from "./viewer.ts";

// v3: filed under the viewer, `romuser:v3:<viewer>:<rom>` (ADR-0085).
const PREFIX = "romuser:v3:";

/** RomM's limits on `pinned_media` (`models/rom.py`). */
export const PINNED_MEDIA_MAX_ITEMS = 100;
export const PINNED_MEDIA_KEY_MAX_LENGTH = 1024;
export const PINNED_MEDIA_KEY_PATTERN = /^(scraped|file|screenshot|artwork):\S/;

/** RomM's `RomUserStatus`. */
export const ROM_USER_STATUSES = ["incomplete", "finished", "completed_100", "retired", "never_playing"] as const;
export type RomUserStatus = (typeof ROM_USER_STATUSES)[number];

export interface RomUser {
  romId: number;
  createdAt: number;
  updatedAt: number;
  /** Epoch ms of the end of the latest play, or null. */
  lastPlayed: number | null;
  isMainSibling: boolean;
  backlogged: boolean;
  nowPlaying: boolean;
  hidden: boolean;
  /** 0 to 10, 0 unset. */
  rating: number;
  /** 0 to 10, 0 unset. */
  difficulty: number;
  /** 0 to 100, 0 unset. */
  completion: number;
  status: RomUserStatus | null;
  /** The media keys a RomM page shows first, in order; null for its default choice. */
  pinnedMedia: string[] | null;
}

/** The fields a props write may set; an absent field is left as it is. */
export interface RomUserChange {
  isMainSibling?: boolean;
  backlogged?: boolean;
  nowPlaying?: boolean;
  hidden?: boolean;
  rating?: number;
  difficulty?: number;
  completion?: number;
  status?: RomUserStatus | null;
  /** A time sets it, `null` clears it. */
  lastPlayed?: number | null;
  /** A list sets it, `null` restores the default. */
  pinnedMedia?: string[] | null;
}

/** What a game answers before anyone touched it: RomM's `rom_user_schema_factory`. */
export function emptyRomUser(romId: number, now: number): RomUser {
  return {
    romId,
    createdAt: now,
    updatedAt: now,
    lastPlayed: null,
    isMainSibling: false,
    backlogged: false,
    nowPlaying: false,
    hidden: false,
    rating: 0,
    difficulty: 0,
    completion: 0,
    status: null,
    pinnedMedia: null,
  };
}

/** One viewer's rows. */
export class RomUserStore {
  private readonly kv: KvService;
  private readonly prefix: string;
  private readonly viewer: string;

  constructor(kv: KvService, viewer: Viewer) {
    this.kv = kv;
    this.viewer = viewer.id;
    this.prefix = `${PREFIX}${this.viewer}:`;
  }

  /** The viewer's stored row for a game, or null when they never touched it. */
  async get(romId: number): Promise<RomUser | null> {
    // Under its current id, else under one it had (ADR-0112).
    for (const id of (await currentIds(this.kv)).all(romId)) {
      const row = parse(romId, await this.kv.get(this.prefix + id));
      if (row !== null) return row;
    }
    return null;
  }

  /**
   * The stored rows for these games. One key listing and a read per stored row, so a page of a
   * library nobody has rated costs one call.
   */
  async many(romIds: readonly number[]): Promise<Map<number, RomUser>> {
    const out = new Map<number, RomUser>();
    if (romIds.length === 0) return out;
    const stored = new Set((await this.kv.list(this.prefix)).map((key) => Number(key.slice(this.prefix.length))));
    const ids = await currentIds(this.kv);
    for (const romId of new Set(romIds)) {
      if (!ids.all(romId).some((id) => stored.has(id))) continue;
      const found = await this.get(romId);
      if (found !== null) out.set(romId, found);
    }
    return out;
  }

  /** Apply a props write, creating the row if need be. */
  async update(romId: number, change: RomUserChange, now: number): Promise<RomUser> {
    const current = (await this.get(romId)) ?? emptyRomUser(romId, now);
    const next: RomUser = { ...current, updatedAt: now };
    if (change.isMainSibling !== undefined) next.isMainSibling = change.isMainSibling;
    if (change.backlogged !== undefined) next.backlogged = change.backlogged;
    if (change.nowPlaying !== undefined) next.nowPlaying = change.nowPlaying;
    if (change.hidden !== undefined) next.hidden = change.hidden;
    if (change.rating !== undefined) next.rating = change.rating;
    if (change.difficulty !== undefined) next.difficulty = change.difficulty;
    if (change.completion !== undefined) next.completion = change.completion;
    if (change.status !== undefined) next.status = change.status;
    if (change.lastPlayed !== undefined) next.lastPlayed = change.lastPlayed;
    if (change.pinnedMedia !== undefined) next.pinnedMedia = change.pinnedMedia;
    await this.write(next);
    return next;
  }

  /**
   * A play that ended at `end`: it becomes the last played and marks the game as now playing, and
   * an unset or "finished" status goes back to "incomplete". A play older than the one recorded
   * changes nothing, so a backfilled session cannot rewind a status set since.
   */
  async played(romId: number, end: number, now: number): Promise<void> {
    const current = (await this.get(romId)) ?? emptyRomUser(romId, now);
    if (current.lastPlayed !== null && end <= current.lastPlayed) return;
    await this.write({
      ...current,
      updatedAt: now,
      lastPlayed: end,
      nowPlaying: true,
      status: current.status === null || current.status === "finished" ? "incomplete" : current.status,
    });
  }

  private async write(row: RomUser): Promise<void> {
    await this.kv.put(
      this.prefix + (await currentIds(this.kv)).of(row.romId),
      JSON.stringify([
        row.createdAt,
        row.updatedAt,
        row.lastPlayed,
        row.isMainSibling,
        row.backlogged,
        row.nowPlaying,
        row.hidden,
        row.rating,
        row.difficulty,
        row.completion,
        row.status,
        row.pinnedMedia,
      ]),
    );
  }
}

function parse(romId: number, raw: string | null): RomUser | null {
  if (!raw) return null;
  try {
    const row: unknown = JSON.parse(raw);
    if (!Array.isArray(row) || row.length !== 12) return null;
    const [createdAt, updatedAt, lastPlayed, isMainSibling, backlogged, nowPlaying, hidden, rating, difficulty, completion, status, pinnedMedia] = row as unknown[];
    return {
      romId,
      createdAt: typeof createdAt === "number" ? createdAt : 0,
      updatedAt: typeof updatedAt === "number" ? updatedAt : 0,
      lastPlayed: typeof lastPlayed === "number" ? lastPlayed : null,
      isMainSibling: isMainSibling === true,
      backlogged: backlogged === true,
      nowPlaying: nowPlaying === true,
      hidden: hidden === true,
      rating: typeof rating === "number" ? rating : 0,
      difficulty: typeof difficulty === "number" ? difficulty : 0,
      completion: typeof completion === "number" ? completion : 0,
      status: isStatus(status) ? status : null,
      pinnedMedia: Array.isArray(pinnedMedia) ? pinnedMedia.filter((key): key is string => typeof key === "string") : null,
    };
  } catch {
    return null;
  }
}

export function isStatus(value: unknown): value is RomUserStatus {
  return typeof value === "string" && (ROM_USER_STATUSES as readonly string[]).includes(value);
}
