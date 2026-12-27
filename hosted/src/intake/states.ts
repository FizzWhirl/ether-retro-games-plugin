// Save states a client uploads: their bytes in Ether's durable namespace, their records in KV (ADR-0051).
//
// RomM keeps a state per user, game and file name (`handler/asset_store.py` `store_state_file`, read at
// `f3ea3e498`): an upload under a name the game already has replaces that state's bytes and keeps its
// id. Argosy uploads a state when the emulator writes one, sends its replacement to `PUT
// /api/states/{id}`, lists a game's states before launching it, and downloads one by its
// `download_path` (`StateCacheManager`). It keeps its own copy of every state, so the server is the
// copy another device restores from, not the only one.
//
// **The bytes are durable blobs** (Ether v0.3.23, ether#856; `intake/durable.ts`): never evicted, so a
// state not restored for months is still there, and outside KV, so a PlayStation or GameCube state of
// several megabytes fits. An upload arrives staged on a declared upload route and is promoted without a
// copy, with the MD5 Ether computed while staging it (ether#870). A refusal is a 413 or 507, and Argosy
// keeps the state and tries again later.
//
// The thumbnail RomM files as a screenshot beside the state (`store_screenshot`, matched to the state
// by name) is kept with the state here, not in the gallery: it is not a gallery shot (`is_gallery`
// false), and it goes when the state goes.
//
// Layout: one key per state, `state:v4:<viewer>:<game id>:<id>`, naming its durable refs (ADR-0118), so two
// uploads at once both stay. A game's states are listed on every launch: one listing of the keys, then a
// read of that game's. The budget, the count and the ids are the plugin's, across every viewer's.

import type { Host, KvService } from "../host.ts";
import { describe, durableRefusal, MAX_KEPT_BYTES, shareNow, type Keepable, type Share } from "./durable.ts";
import { BytesRefused, RecordsFull, type KeptBytes, type Naming } from "./kept-bytes.ts";
import { everyones, GameRecords, type Entry, type Filed } from "./game-records.ts";
import { contentHash, storedName } from "./saves.ts";
import { SCREENSHOT_USERNAME } from "./screenshots.ts";
import { rommUserId, type Viewer } from "./viewer.ts";
import { splitExtension } from "../sources/names.ts";

/** A state's thumbnail, as stored with it. */
export interface StateShot {
  fileName: string;
  size: number;
  /** The thumbnail's durable ref. */
  blob: string;
  createdAt: string;
  updatedAt: string;
}

/** One state's metadata, as its key's value: the key says whose it is, its game and its id. */
interface StoredState {
  /** The game's platform when the state was first uploaded, for RomM's `file_path`. */
  platformSlug: string;
  fileName: string;
  /** The emulator folder the client names, such as `retroarch-snes9x`; null when it named none. */
  emulator: string | null;
  /** The libretro core that wrote it, when the client says. */
  core: string | null;
  size: number;
  /** MD5 of the bytes, RomM's `content_hash`. */
  contentHash: string;
  /** The device that wrote the current bytes, when the client named one. */
  originDeviceId: string | null;
  createdAt: string;
  updatedAt: string;
  shot: StateShot | null;
  /** The bytes' durable ref, `durable:<sha256>`. */
  blob: string;
}

export interface StateRecord extends StoredState, Filed {
  /** The Ether viewer whose state it is (ADR-0085). */
  viewer: string;
}

/** The largest state with its thumbnail: the most Ether stages for an upload (`MAX_KEPT_BYTES`, `intake/durable.ts`). */
export const MAX_STATE_BYTES = MAX_KEPT_BYTES;

/**
 * How many bytes of states and thumbnails the plugin keeps at Ether's default quota: all of the 1 GiB
 * durable namespace but the 128 MiB screenshots may take and 128 MiB only saves can (ADR-0056). It grows
 * with the quota the owner sets (`shareNow`, ADR-0114). A state is disposable and a
 * save is not, so states may not crowd saves out; saves have no budget of their own and may use whatever states have not.
 */
export const STATE_BUDGET_BYTES = 768 * 1024 * 1024;

/** How many states the plugin keeps at the default quota, every viewer's together: each takes one or two blobs. */
export const MAX_STATES = 1000;

const STATE_SHARE: Share = { bytes: STATE_BUDGET_BYTES, count: MAX_STATES, ofFiles: 0.3, most: 2000 };

const PREFIX = "state:v4:";

export class StateError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "StateError";
    this.status = status;
  }
}

/** What an upload names; a field left undefined keeps the stored value. */
export interface StateWrite extends Keepable {
  emulator?: string | null;
  core?: string;
  /** The writing device: on a new upload only when named, on a replacement always (null for none), as RomM does. */
  originDeviceId?: string | null;
  shot?: (Keepable & { fileName: string }) | null;
  now?: () => Date;
}

/** RomM's `StateSchema` (`endpoints/responses/assets.py`): every field, so a strict decoder finds each key. */
export function statePayload(record: StateRecord): Record<string, unknown> {
  const { stem, extension } = splitExtension(record.fileName);
  const filePath = `users/${SCREENSHOT_USERNAME}/states/${record.platformSlug}/${record.romId}${record.emulator ? `/${record.emulator}` : ""}`;
  return {
    id: record.id,
    rom_id: record.romId,
    user_id: rommUserId(record.viewer),
    file_name: record.fileName,
    file_name_no_tags: stem,
    file_name_no_ext: stem,
    file_extension: extension,
    file_path: filePath,
    file_size_bytes: record.size,
    full_path: `${filePath}/${record.fileName}`,
    // RomM's `download_path`: the content route, with the version and name joined so a cache keyed on
    // the URL sees a replacement. The route ignores both. Argosy downloads from exactly this.
    download_path:
      `/api/states/${record.id}/content` +
      `?timestamp=${encodeURIComponent(record.updatedAt)}&name=${encodeURIComponent(record.fileName)}`,
    missing_from_fs: false,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    is_favorite: false,
    labels: [],
    channel_id: null,
    content_hash: record.contentHash,
    emulator: record.emulator,
    core: record.core,
    is_public: false,
    screenshot: record.shot === null ? null : shotPayload(record, record.shot),
    origin_device_id: record.originDeviceId,
  };
}

/** RomM's `ScreenshotSchema` for a state's thumbnail. Its id is the state's: the thumbnail has no other. */
function shotPayload(record: StateRecord, shot: StateShot): Record<string, unknown> {
  const { stem, extension } = splitExtension(shot.fileName);
  const filePath = `users/${SCREENSHOT_USERNAME}/screenshots/${record.platformSlug}/${record.romId}`;
  return {
    id: record.id,
    rom_id: record.romId,
    user_id: rommUserId(record.viewer),
    file_name: shot.fileName,
    file_name_no_tags: stem,
    file_name_no_ext: stem,
    file_extension: extension,
    file_path: filePath,
    file_size_bytes: shot.size,
    full_path: `${filePath}/${shot.fileName}`,
    download_path:
      `/api/states/${record.id}/screenshot` +
      `?timestamp=${encodeURIComponent(shot.updatedAt)}&name=${encodeURIComponent(shot.fileName)}`,
    missing_from_fs: false,
    created_at: shot.createdAt,
    updated_at: shot.updatedAt,
    is_gallery: false,
    is_public: false,
  };
}

/**
 * One viewer's states: records in KV, bytes durable.
 *
 * **Every store is one viewer's**, as saves are (`intake/saves.ts`): another viewer's id is not found,
 * and a write files under this viewer. Identical bytes share one durable
 * ref whoever stored them, so none is deleted here, only noted as perhaps unnamed (`intake/kept-bytes.ts`).
 *
 * A write stores the bytes first and the record last, so a crash between them leaves a noted blob
 * rather than an id with none.
 */
export class StateStore {
  private readonly host: Host;
  private readonly viewer: string;
  private readonly states: GameRecords<StoredState>;
  private readonly kept: KeptBytes;

  constructor(host: Host, viewer: Viewer, kept: KeptBytes) {
    this.host = host;
    this.viewer = viewer.id;
    this.states = new GameRecords(host.kv, PREFIX, viewer, storedState);
    this.kept = kept;
  }

  /** This viewer's states, oldest first, or only those of some games. */
  async records(games?: readonly number[]): Promise<StateRecord[]> {
    return (await this.states.list(games))
      .map(({ record }) => ({ ...record, viewer: this.viewer }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  }

  /** The ids of this viewer's states. */
  async ids(): Promise<number[]> {
    return await this.states.ids();
  }

  async get(id: number): Promise<StateRecord | null> {
    const found = await this.states.get(id);
    return found === null ? null : { ...found.record, viewer: this.viewer };
  }

  /**
   * `POST /api/states`: store a state under its game and name, replacing the one already there
   * (its id and creation time kept), as RomM's `store_state_file` does.
   */
  async add(input: StateWrite & { romId: number; platformSlug: string; fileName: string }): Promise<StateRecord> {
    const fileName = checkedName(input.fileName, "State file");
    // Two uploads of one name at the same moment can both be new; the newest is the one replaced.
    const existing = (await this.states.list([input.romId]))
      .filter(({ record }) => record.fileName === fileName)
      .sort((a, b) => b.record.updatedAt.localeCompare(a.record.updatedAt))[0];
    return this.write(existing, {
      ...input,
      fileName,
      // On a new state the origin is the naming device; on one already there, a write that names
      // none leaves it (RomM passes only the fields a request set).
      originDeviceId: input.originDeviceId ?? (existing === undefined ? null : undefined),
    });
  }

  /** `PUT /api/states/{id}`: new bytes and/or thumbnail for a state that exists, under its own name. */
  async replace(id: number, input: Partial<StateWrite>): Promise<StateRecord | null> {
    const existing = await this.states.get(id);
    if (existing === null) return null;
    const { romId, platformSlug, fileName } = existing.record;
    return this.write(existing, { romId, platformSlug, fileName, ...input });
  }

  async remove(id: number): Promise<boolean> {
    const gone = await this.states.get(id);
    if (gone === null) return false;
    await this.kept.drop(blobsOf(gone.record), async () => await this.states.remove(gone.key));
    return true;
  }

  private async write(
    held: Entry<StoredState> | undefined,
    input: Partial<StateWrite> & { romId: number; platformSlug: string; fileName: string },
  ): Promise<StateRecord> {
    const existing = held?.record;
    const content = describe(input, contentHash);
    if (content !== null && content.size === 0) throw new StateError("a state must contain bytes");
    if (existing === undefined && content === null) throw new StateError("a new state needs its file");
    const shotContent = input.shot ? describe(input.shot, contentHash) : null;
    const shot = input.shot && shotContent !== null ? { fileName: checkedName(input.shot.fileName, "Screenshot file"), ...shotContent } : null;
    const size = content?.size ?? existing!.size;
    const shotSize = shot !== null ? shot.size : (existing?.shot?.size ?? 0);
    if (size + shotSize > MAX_STATE_BYTES) {
      throw new StateError(`a state and its screenshot may be at most ${MAX_STATE_BYTES} bytes together, and these are ${size + shotSize}.`, 413);
    }
    // The count and the budget are the plugin's, every viewer's states together (ADR-0056, ADR-0085).
    const limit = await shareNow(this.host, STATE_SHARE);
    const place = held === undefined ? await this.states.place(input.romId) : null;
    if (place !== null && place.everyones >= limit.count) {
      // The limit is everyone's (ADR-0085): a figure here would tell one viewer what the others keep.
      throw new StateError("the plugin's shared limit on states is reached. Delete a state to make room.", 507);
    }
    const before = existing === undefined ? 0 : existing.size + (existing.shot?.size ?? 0);
    const more = size + shotSize - before;
    // Every record is read only when what is held of all kinds leaves the states' share in doubt.
    if (limit.held + more > limit.bytes && (await this.everyonesBytes()) + more > limit.bytes) {
      throw new StateError("the plugin's shared space for states is full. Delete a state to make room.", 507);
    }

    const at = (input.now?.() ?? new Date()).toISOString();
    // A thumbnail whose bytes a stopped request lost is dropped here, or no later state could be stored over it.
    const heldShot = shot === null && existing?.shot && (await this.kept.has(existing.shot.blob)) ? existing.shot : null;
    const stored = (blob: string, shotBlob: string | undefined): StoredState => ({
      platformSlug: existing?.platformSlug ?? input.platformSlug,
      fileName: input.fileName,
      emulator: input.emulator !== undefined ? input.emulator : (existing?.emulator ?? null),
      core: input.core ?? existing?.core ?? null,
      size,
      contentHash: content?.md5 ?? existing!.contentHash,
      originDeviceId: input.originDeviceId !== undefined ? input.originDeviceId : (existing?.originDeviceId ?? null),
      createdAt: existing?.createdAt ?? at,
      updatedAt: content !== null || existing === undefined ? at : existing.updatedAt,
      shot:
        shot !== null
          ? { fileName: shot.fileName, size: shot.size, blob: shotBlob!, createdAt: existing?.shot?.createdAt ?? at, updatedAt: at }
          : heldShot,
      blob,
    });
    const { key, id } = held !== undefined ? { key: held.key, id: held.record.id } : place!;
    try {
      const [blob, shotBlob] = await this.kept.write({
        key,
        files: [
          content !== null ? { name: input.fileName, from: content.from } : { ref: existing!.blob },
          ...(shot !== null ? [{ name: shot.fileName, from: shot.from }] : heldShot === null ? [] : [{ ref: heldShot.blob }]),
        ],
        record: ([ref, shotRef]) => JSON.stringify(stored(ref!, shotRef)),
        ...(existing === undefined ? {} : { was: blobsOf(existing) }),
      });
      return { ...stored(blob!, shotBlob), id, romId: input.romId, viewer: this.viewer };
    } catch (caught) {
      if (caught instanceof RecordsFull) throw new StateError("the plugin's storage has no room for another record. Delete a state to make room.", 507);
      if (!(caught instanceof BytesRefused)) throw caught;
      const refusal = await durableRefusal(this.host, caught, "state");
      throw new StateError(refusal.message, refusal.status);
    }
  }

  private async everyonesBytes(): Promise<number> {
    return (await everyones(this.host.kv, PREFIX, storedState)).reduce((sum, { stored: state }) => sum + state.size + (state.shot?.size ?? 0), 0);
  }
}

/** Every viewer's states, each with the durable refs it and its thumbnail name. */
export async function stateBlobs(kv: KvService): Promise<Naming[]> {
  return (await everyones(kv, PREFIX, storedState)).map(({ key, stored }) => ({ key, refs: blobsOf(stored) }));
}

/** Whether a key is a state's that names `ref` as its thumbnail alone: the state is still whole without it. */
export async function isOnlyThumbnail(kv: KvService, key: string, ref: string): Promise<boolean> {
  if (!key.startsWith(PREFIX)) return false;
  const state = storedState(JSON.parse((await kv.get(key)) ?? "{}") as Partial<StoredState>);
  return state !== null && state.blob !== ref && state.shot?.blob === ref;
}

/** The durable refs a state names: its own, and its thumbnail's. */
function blobsOf(state: StoredState): string[] {
  return state.shot === null ? [state.blob] : [state.blob, state.shot.blob];
}

/** The name a file is stored under, refused when there is none (RomM's `sanitize_asset_filename`). */
function checkedName(raw: string, what: string): string {
  const name = storedName(raw);
  if (name === null) throw new StateError(`${what} has no filename`);
  return name;
}

function storedState(value: Partial<StoredState>): StoredState | null {
  return typeof value.platformSlug === "string" &&
    typeof value.fileName === "string" &&
    typeof value.size === "number" &&
    typeof value.contentHash === "string" &&
    typeof value.blob === "string" &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string"
    ? (value as StoredState)
    : null;
}
