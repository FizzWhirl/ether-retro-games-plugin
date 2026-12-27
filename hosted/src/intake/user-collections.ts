// A viewer's own collections and favourites, in Ether's KV.
//
// RomM keeps a user's collections in its database: a name, a description, a set of rom ids and two
// flags, `is_favorite` and `is_public`. Argosy reads and writes them both ways
// (`RomMCollectionSyncService`): favourites are one collection with `is_favorite`, which it finds by
// that flag, creates when absent, and rewrites whole on every toggle; a user collection is created
// by name and then rewritten whole with `rom_ids`.
//
// **Each viewer's own** (ADR-0085). A collection is filed under the Ether viewer whose request made
// it, and no other viewer lists, reads, changes or deletes it; its `user_id` is that viewer's RomM
// user (`intake/viewer.ts`). Ids are one namespace across viewers, so an id names one collection.
//
// **Small records, bounded.** One KV key per collection and no list of them beside it (ADR-0118), so a
// toggle rewrites one collection, and two made at once both stay. The rom list is capped at {@link MAX_ROM_IDS} (about 40 KB of
// JSON at most) and the count at {@link MAX_COLLECTIONS}, so the whole feature is bounded at a few
// megabytes of the 50 MiB the plugin shares with its index and saves. A write over a cap is refused
// with a message naming it, never truncated: dropping a favourite silently is the one wrong answer.
//
// Rom ids are the adapter's game ids (`game.id`), stored as given. They are not checked against the
// catalogue: a collection outlives a rebuild that drops a game, and the client ignores an id it
// does not hold (Argosy maps `rom_ids` through its own table and skips the rest).

import type { KvService } from "../host.ts";
import { currentIds, type CurrentIds } from "../sources/former-ids.ts";
import { idIn, unusedId } from "./record-keys.ts";
import { rommUserId, type Viewer } from "./viewer.ts";

/** The owner name RomM reports. */
export const COLLECTION_OWNER = "ether";

/** The most rom ids one collection may hold. A favourites list longer than this is refused. */
export const MAX_ROM_IDS = 5000;
/** The most collections one viewer keeps, favourites included. */
export const MAX_COLLECTIONS = 100;
/** RomM's `COLLECTION_NAME_MAX_LENGTH`. */
export const MAX_NAME_LENGTH = 400;
/** A description is prose; this keeps one record small whatever a client sends. */
export const MAX_DESCRIPTION_LENGTH = 4000;

/** `<viewer>:<id>` (ADR-0085). */
const RECORD_PREFIX = "collection:v2:record:";

export interface CollectionRecord {
  id: number;
  /** The Ether viewer whose collection it is: the key's, never a stored field. */
  viewer: string;
  name: string;
  description: string;
  romIds: number[];
  isFavorite: boolean;
  isPublic: boolean;
  createdAt: string;
  updatedAt: string;
}

/** RomM's `CollectionSchema`: every field, none null where Argosy's `RomMCollection` is non-null. */
export interface CollectionPayload {
  id: number;
  name: string;
  description: string;
  rom_ids: number[];
  rom_count: number;
  path_cover_small: null;
  path_cover_large: null;
  path_covers_small: string[];
  path_covers_large: string[];
  url_cover: string;
  is_public: boolean;
  is_favorite: boolean;
  is_virtual: boolean;
  is_smart: boolean;
  user_id: number;
  owner_username: string;
  created_at: string;
  updated_at: string;
}

export class CollectionError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "CollectionError";
    this.status = status;
  }
}

export function collectionPayload(record: CollectionRecord): CollectionPayload {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    rom_ids: [...record.romIds],
    rom_count: record.romIds.length,
    path_cover_small: null,
    path_cover_large: null,
    path_covers_small: [],
    path_covers_large: [],
    url_cover: "",
    is_public: record.isPublic,
    is_favorite: record.isFavorite,
    is_virtual: false,
    is_smart: false,
    user_id: rommUserId(record.viewer),
    owner_username: COLLECTION_OWNER,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
  };
}

/**
 * A rom id list from RomM's `rom_ids` form field: a JSON array of integers (`[1,2,3]`), as RomM
 * validates it strictly. Duplicates are dropped, keeping the first. Anything else is the reason it
 * cannot be read, which RomM answers as a 422.
 */
export function parseRomIds(raw: string): number[] | { detail: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { detail: "Invalid list for rom_ids field in update collection" };
  }
  if (!Array.isArray(parsed)) return { detail: "Invalid list for rom_ids field in update collection" };
  const out: number[] = [];
  const seen = new Set<number>();
  for (const value of parsed) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      return { detail: "Invalid list for rom_ids field in update collection" };
    }
    if (!seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  if (out.length > MAX_ROM_IDS) {
    return { detail: `a collection holds at most ${MAX_ROM_IDS} roms; this one names ${out.length}` };
  }
  return out;
}

/** One viewer's collections. */
export class CollectionStore {
  private readonly kv: KvService;
  private readonly viewer: string;
  private readonly now: () => number;

  constructor(kv: KvService, viewer: Viewer, now: () => number = Date.now) {
    this.kv = kv;
    this.viewer = viewer.id;
    this.now = now;
  }

  async get(id: number): Promise<CollectionRecord | null> {
    return await this.read(id, await currentIds(this.kv));
  }

  private async read(id: number, ids: CurrentIds): Promise<CollectionRecord | null> {
    const raw = await this.kv.get(this.recordKey(id));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<CollectionRecord>;
      if (typeof parsed.name !== "string") return null;
      return {
        id,
        viewer: this.viewer,
        name: parsed.name,
        description: typeof parsed.description === "string" ? parsed.description : "",
        // Each game by its current id, once: two games may have become one (ADR-0112).
        romIds: Array.isArray(parsed.romIds) ? [...new Set(parsed.romIds.filter((rom): rom is number => Number.isSafeInteger(rom)).map((rom) => ids.of(rom)))] : [],
        isFavorite: parsed.isFavorite === true,
        isPublic: parsed.isPublic === true,
        createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      };
    } catch {
      return null;
    }
  }

  /** Every collection, in creation order. */
  async list(): Promise<CollectionRecord[]> {
    const ids = await currentIds(this.kv);
    const out: CollectionRecord[] = [];
    for (const key of await this.kv.list(`${RECORD_PREFIX}${this.viewer}:`)) {
      const record = await this.read(idIn(key), ids);
      if (record !== null) out.push(record);
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  }

  /**
   * Create a collection.
   *
   * **A second favourites collection is the first one.** Argosy looks its favourites up by the flag
   * and creates them when the list has none; a create that raced an earlier one, or a retry after a
   * lost answer, would otherwise leave two, and the client would follow whichever came first. A name
   * another collection already has is RomM's 409.
   */
  async create(input: { name: string; description?: string; isFavorite?: boolean; isPublic?: boolean }): Promise<{ record: CollectionRecord; created: boolean }> {
    const name = input.name.trim();
    const description = (input.description ?? "").trim();
    if (name.length > MAX_NAME_LENGTH) throw new CollectionError(`a collection name is at most ${MAX_NAME_LENGTH} characters`, 422);
    if (description.length > MAX_DESCRIPTION_LENGTH) throw new CollectionError(`a description is at most ${MAX_DESCRIPTION_LENGTH} characters`, 422);
    const existing = await this.list();
    if (input.isFavorite === true) {
      const favourite = existing.find((record) => record.isFavorite);
      if (favourite !== undefined) return { record: favourite, created: false };
    }
    if (name === "") throw new CollectionError("a collection needs a name", 422);
    if (existing.some((record) => record.name === name)) throw new CollectionError(`Collection ${name} already exists`, 409);
    if (existing.length >= MAX_COLLECTIONS) throw new CollectionError(`at most ${MAX_COLLECTIONS} collections can be kept`, 409);

    const id = unusedId(await this.kv.list(RECORD_PREFIX));
    const stamp = new Date(this.now()).toISOString();
    const record: CollectionRecord = {
      id,
      viewer: this.viewer,
      name,
      description,
      romIds: [],
      isFavorite: input.isFavorite === true,
      isPublic: input.isPublic === true,
      createdAt: stamp,
      updatedAt: stamp,
    };
    await this.write(record);
    return { record, created: true };
  }

  /**
   * Replace a collection's roms, and its name or description when given (RomM's `update_collection`
   * keeps either when the form leaves it out). `updated_at` always moves forward: Argosy compares it
   * with the time of its last favourites sync to decide whether to merge again.
   */
  async update(id: number, change: { romIds: number[]; name?: string; description?: string; isPublic?: boolean }): Promise<CollectionRecord | null> {
    const record = await this.get(id);
    if (record === null) return null;
    if (change.romIds.length > MAX_ROM_IDS) {
      throw new CollectionError(`a collection holds at most ${MAX_ROM_IDS} roms; this one names ${change.romIds.length}`, 422);
    }
    const updated: CollectionRecord = { ...record, romIds: [...change.romIds] };
    if (change.name !== undefined) {
      const name = change.name.trim();
      if (name === "") throw new CollectionError("a collection needs a name", 422);
      if (name.length > MAX_NAME_LENGTH) throw new CollectionError(`a collection name is at most ${MAX_NAME_LENGTH} characters`, 422);
      if (name !== record.name && (await this.list()).some((other) => other.id !== id && other.name === name)) {
        throw new CollectionError(`Collection ${name} already exists`, 409);
      }
      updated.name = name;
    }
    if (change.description !== undefined) {
      const description = change.description.trim();
      if (description.length > MAX_DESCRIPTION_LENGTH) throw new CollectionError(`a description is at most ${MAX_DESCRIPTION_LENGTH} characters`, 422);
      updated.description = description;
    }
    if (change.isPublic !== undefined) updated.isPublic = change.isPublic;
    const previous = Date.parse(record.updatedAt);
    const at = Number.isFinite(previous) ? Math.max(this.now(), previous + 1) : this.now();
    updated.updatedAt = new Date(at).toISOString();
    await this.write(updated);
    return updated;
  }

  async remove(id: number): Promise<boolean> {
    const record = await this.get(id);
    if (record === null) return false;
    await this.kv.delete(this.recordKey(id));
    return true;
  }

  private async write({ viewer: _viewer, ...record }: CollectionRecord): Promise<void> {
    await this.kv.put(this.recordKey(record.id), JSON.stringify(record));
  }

  private recordKey(id: number): string {
    return `${RECORD_PREFIX}${this.viewer}:${id}`;
  }
}
