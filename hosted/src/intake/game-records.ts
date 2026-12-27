// One viewer's records of one kind, each filed under its game: `<prefix><viewer>:<game id>:<record id>`
// (ADR-0118). States and screenshots are listed a game at a time, on every launch and every game page, so
// the game is in the key: a listing reads the keys, then only that game's records.
//
// The key says whose the record is, its game and its id, so none of the three is stored in the value. The
// game is the one it was filed under; a game that has since changed id (ADR-0112) is found by either.

import type { KvService } from "../host.ts";
import { currentIds } from "../sources/former-ids.ts";
import { idIn, unusedId } from "./record-keys.ts";
import type { Viewer } from "./viewer.ts";

/** What a record's key says of it. */
export interface Filed {
  id: number;
  /** The game's current id. */
  romId: number;
}

/** A record and the key it is under, which a change writes back to. */
export interface Entry<T> {
  key: string;
  record: T & Filed;
}

export class GameRecords<T extends object> {
  private readonly kv: KvService;
  private readonly prefix: string;
  private readonly own: string;
  /** A stored value as a record, or null for one that is not. */
  private readonly read: (value: Partial<T>) => T | null;

  constructor(kv: KvService, prefix: string, viewer: Viewer, read: (value: Partial<T>) => T | null) {
    this.kv = kv;
    this.prefix = prefix;
    this.own = `${prefix}${viewer.id}:`;
    this.read = read;
  }

  /** This viewer's records, or one game's by any id it has had. */
  async list(games?: readonly number[]): Promise<Array<Entry<T>>> {
    const ids = await currentIds(this.kv);
    const wanted = games === undefined ? null : new Set(games.map((id) => ids.of(id)));
    const out: Array<Entry<T>> = [];
    for (const key of await this.kv.list(this.own)) {
      const romId = ids.of(Number.parseInt(key.slice(this.own.length), 10));
      if (wanted !== null && !wanted.has(romId)) continue;
      const stored = await this.value(key);
      if (stored !== null) out.push({ key, record: { ...stored, id: idIn(key), romId } });
    }
    return out;
  }

  /** The ids of this viewer's records, by their keys alone. */
  async ids(): Promise<number[]> {
    return (await this.kv.list(this.own)).map(idIn);
  }

  async get(id: number): Promise<Entry<T> | null> {
    const key = (await this.kv.list(this.own)).find((held) => idIn(held) === id);
    const stored = key === undefined ? null : await this.value(key);
    if (key === undefined || stored === null) return null;
    const romId = (await currentIds(this.kv)).of(Number.parseInt(key.slice(this.own.length), 10));
    return { key, record: { ...stored, id, romId } };
  }

  /** The key a new record of this game goes under, with an id no viewer's record has, and how many records everyone has. */
  async place(romId: number): Promise<{ key: string; id: number; everyones: number }> {
    const keys = await this.kv.list(this.prefix);
    const id = unusedId(keys);
    return { key: `${this.own}${(await currentIds(this.kv)).of(romId)}:${id}`, id, everyones: keys.length };
  }

  async remove(key: string): Promise<void> {
    await this.kv.delete(key);
  }

  private async value(key: string): Promise<T | null> {
    return storedValue(await this.kv.get(key), this.read);
  }
}

/** Every viewer's stored records under a prefix, with their keys. */
export async function everyones<T>(kv: KvService, prefix: string, read: (value: Partial<T>) => T | null): Promise<Array<{ key: string; stored: T }>> {
  const out: Array<{ key: string; stored: T }> = [];
  for (const key of await kv.list(prefix)) {
    const stored = storedValue(await kv.get(key), read);
    if (stored !== null) out.push({ key, stored });
  }
  return out;
}

function storedValue<T>(raw: string | null, read: (value: Partial<T>) => T | null): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<T> | null;
    return parsed === null || typeof parsed !== "object" ? null : read(parsed);
  } catch {
    return null;
  }
}
