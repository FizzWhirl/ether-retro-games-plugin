// Save files: their bytes in Ether's durable namespace, their records in KV (ADR-0051).
//
// A save is the one kind of data in this plugin that must not be lost. The library cache evicts what
// nobody opened lately, so a save's bytes go to the **durable namespace** (Ether v0.3.23, ether#856;
// `intake/durable.ts`), which keeps them until the plugin deletes them, and only its record goes to KV.
// An upload arrives staged on a declared upload route, already hashed by Ether (ether#870), and is
// promoted there without a copy.
//
// A save over `MAX_SAVE_BYTES`, or one Ether's durable storage has no room for, is refused with a
// message that names the limit, before anything is written. Refusing a save is recoverable; accepting
// one and dropping it later is not.
//
// **The hash is RomM's: MD5 of the file, or of what is inside a ZIP** (`zip-hash.ts`). It detects "this save changed since the device last
// synced", and sync negotiation compares it directly with the MD5 a client computes over its own copy
// (`intake/sync.ts`), so it has to be the same digest. A staged upload carries Ether's MD5; bytes given
// any other way (a small JSON body, a test) are hashed in `md5.ts`, since QuickJS has no crypto module.

import type { Host, KvService } from "../host.ts";
import { describe, durableRefusal, MAX_KEPT_BYTES, type Keepable } from "./durable.ts";
import { BytesRefused, RecordsFull, type KeptBytes, type Naming } from "./kept-bytes.ts";
import { dropMarks, type SyncMark } from "./devices.ts";
import { idIn, unusedId } from "./record-keys.ts";
import { md5Hex } from "./md5.ts";
import { zipHash } from "./zip-hash.ts";
import { Viewer, rommUserId } from "./viewer.ts";
import { currentIds, type CurrentIds } from "../sources/former-ids.ts";
import { baseOf, splitExtension } from "../sources/names.ts";

/** One save's metadata, as stored. */
export interface SaveRecord {
  id: number;
  /** The Ether viewer whose save it is: the store's, never anything stored or sent (ADR-0085). */
  viewer: string;
  romId: number;
  fileName: string;
  /** Which emulator wrote it, as the client reports it. */
  emulator: string;
  slot: string;
  size: number;
  /** RomM's `content_hash`: the file's MD5, or a ZIP's composite one (`zip-hash.ts`). Change detection, not integrity. */
  contentHash: string;
  createdAt: string;
  updatedAt: string;
  /** The bytes: a durable ref, `durable:<sha256>` (`intake/durable.ts`). */
  blob: string;
  /** The device whose upload made this save; absent when the upload named none (RomM's `origin_device_id`). */
  originDeviceId?: string;
  /**
   * The device whose upload made `updatedAt` what it is. In the record, so a save and "this device holds it"
   * are one write: the device's own mark is a second key, which may find no room (`devices.ts`, `writersMark`).
   */
  writtenBy?: string;
}

/** The RomM shape a client actually reads. */
export interface SavePayload {
  id: number;
  rom_id: number;
  user_id: number;
  file_name: string;
  file_name_no_tags: string;
  file_name_no_ext: string;
  file_extension: string;
  file_size_bytes: number;
  download_path: string;
  emulator: string;
  slot: string;
  content_hash: string;
  created_at: string;
  updated_at: string;
  origin_device_id: string | null;
  device_syncs: Array<{
    device_id: string;
    device_name: string;
    last_synced_at: string;
    is_untracked: boolean;
    is_current: boolean;
  }>;
}

/** The largest save accepted: the most Ether stages for an upload (`MAX_KEPT_BYTES`, `intake/durable.ts`). */
export const MAX_SAVE_BYTES = MAX_KEPT_BYTES;

/** The slot RomM uses when a client does not name one. */
export const DEFAULT_SLOT = "1";

/**
 * The versions a named slot keeps, the newest among them (ADR-0113): what Argosy and Grout ask for
 * (`autocleanup_limit=10`), and the most any client gets. RomM's own cap is 50; here every version is
 * a KV key, and another for each device that holds it, of the plugin's 10,000.
 */
export const MAX_SLOT_VERSIONS = 10;

/** The superseded versions one viewer keeps over every game, the oldest going first. */
export const MAX_SUPERSEDED = 1000;

// `<viewer>:<id>`, one key per save and no list of them beside it (ADR-0118). Every save is one viewer's
// (ADR-0085). Ids are one namespace across viewers, so an id names one save whoever asks; another
// viewer's is not there.
const RECORD_PREFIX = "save:v3:record:";

export class SaveError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "SaveError";
    this.status = status;
  }
}

/**
 * A save's content hash: the MD5 of its bytes, as 32 hex digits.
 *
 * RomM's `content_hash` is exactly this, and Grout reports the MD5 of its local file, so equal
 * bytes give equal hashes on both sides of a negotiation. It is change detection, not a defence
 * against a forged save.
 */
export function contentHash(bytes: Uint8Array): string {
  return md5Hex(bytes);
}

/** The tag RomM puts in a slot version's name (`utils/uploads.py`, `DATETIME_TAG_PATTERN`). */
const VERSION_TAG = / \[\d{4}-\d{2}-\d{2}[ _]\d{2}-\d{2}-\d{2}(?:-\d+)?\]$/;

/**
 * The name an upload is stored under: its last path component, or null when nothing is left, as RomM's
 * `sanitize_asset_filename` reads it. Dots inside a name are the game's (`Wait... What.srm`): only a name
 * that is nothing but `.` or `..` is a path.
 */
export function storedName(raw: string): string | null {
  const trimmed = raw.trim();
  const name = baseOf(trimmed).trim();
  return name === "" || name === "." || name === ".." ? null : name;
}

/** A save's file name without its version tag. */
export function untaggedName(fileName: string): string {
  const { stem, extension } = splitExtension(fileName);
  const name = stem.replace(VERSION_TAG, "");
  return extension === "" ? name : `${name}.${extension}`;
}

/** RomM's name for a version written now: `game [2026-12-23_10-15-00-123].srm`. */
function versionName(fileName: string, at: string): string {
  const { stem, extension } = splitExtension(untaggedName(fileName));
  const tag = `${stem} [${at.slice(0, 10)}_${at.slice(11, 23).replace(/[:.]/g, "-")}]`;
  return extension === "" ? tag : `${tag}.${extension}`;
}

/**
 * Which versions belong together: one game's slot, as one emulator writes it. RomM prunes by the same
 * "lineage", so an emulator's uploads never push out the only save another can read.
 */
function lineageOf(record: Pick<SaveRecord, "romId" | "slot" | "emulator" | "fileName">): string {
  return [record.romId, record.slot, record.emulator, splitExtension(record.fileName).extension.toLowerCase()].join("\u0000");
}

/** Newest first; a tie goes to the higher id, as RomM's does. */
function newestFirst(a: SaveRecord, b: SaveRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id;
}

/** What a save's payload says of the devices that hold it. */
export interface SaveDevices {
  syncs?: SyncMark[];
  /** The viewer's registered devices, by id. */
  deviceNames?: ReadonlyMap<string, string>;
  /** The device asking. */
  currentDevice?: string;
}

/**
 * RomM's `device_syncs` (`_build_save_schema`): a device is **current** when the version it last synced is
 * not older than the save, whichever device that is. The device asking comes first, and one that has not
 * synced this save is listed as not current. A mark whose device has since been removed is
 * `is_untracked`: the sync still happened, so hiding it would lose history a client uses to decide
 * what to push.
 */
function deviceSyncs(record: SaveRecord, { syncs = [], deviceNames = new Map(), currentDevice = "" }: SaveDevices): SavePayload["device_syncs"] {
  const updated = Date.parse(record.updatedAt);
  const entries = syncs.map((mark) => ({
    device_id: mark.deviceId,
    device_name: deviceNames.get(mark.deviceId) ?? "",
    last_synced_at: mark.lastSynced,
    is_untracked: !deviceNames.has(mark.deviceId),
    is_current: Date.parse(mark.lastSynced) >= updated,
  }));
  const name = deviceNames.get(currentDevice);
  if (name !== undefined && !entries.some((entry) => entry.device_id === currentDevice)) {
    entries.push({ device_id: currentDevice, device_name: name, last_synced_at: record.updatedAt, is_untracked: false, is_current: false });
  }
  return entries.sort((a, b) => Number(b.device_id === currentDevice) - Number(a.device_id === currentDevice));
}

/** The payload a client reads. */
export function savePayload(record: SaveRecord, devices: SaveDevices = {}): SavePayload {
  const { stem, extension } = splitExtension(record.fileName);
  return {
    id: record.id,
    rom_id: record.romId,
    user_id: rommUserId(record.viewer),
    file_name: record.fileName,
    file_name_no_tags: untaggedName(record.fileName),
    file_name_no_ext: stem,
    file_extension: extension,
    file_size_bytes: record.size,
    download_path: `/api/saves/${record.id}/content`,
    emulator: record.emulator,
    slot: record.slot || DEFAULT_SLOT,
    content_hash: record.contentHash,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    origin_device_id: record.originDeviceId ?? null,
    device_syncs: deviceSyncs(record, devices),
  };
}

/**
 * One viewer's save files: records in KV, bytes durable.
 *
 * **Every store is one viewer's**: `get`, `list` and `remove` see only that
 * viewer's saves, and `put` files under that viewer, so another viewer's id is not found here. The
 * bytes are content-addressed (`durable:<sha256>`), so two viewers' identical saves share one blob;
 * none is deleted here, only noted as perhaps unnamed (`intake/kept-bytes.ts`).
 *
 * Every write is the bytes first, then the one record, so a save is never half-stored: a crash leaves
 * a noted blob, never an id that points at nothing.
 */
export class SaveStore {
  private readonly host: Host;
  private readonly kv: KvService;
  private readonly viewer: string;
  private readonly kept: KeptBytes;

  constructor(host: Host, viewer: Viewer, kept: KeptBytes) {
    this.host = host;
    this.kv = host.kv;
    this.viewer = viewer.id;
    this.kept = kept;
  }

  /** This viewer's save ids. */
  async ids(): Promise<number[]> {
    return (await this.kv.list(this.prefix())).map(idIn).filter((id) => !Number.isNaN(id));
  }

  async get(id: number): Promise<SaveRecord | null> {
    return await this.read(id, await currentIds(this.kv));
  }

  private async read(id: number, ids: CurrentIds): Promise<SaveRecord | null> {
    const stored = parseRecord(await this.kv.get(this.prefix() + id));
    return stored === null ? null : { ...stored, romId: ids.of(stored.romId), id, viewer: this.viewer };
  }

  /** This viewer's saves, newest first, optionally for one game: by its current id or one it had (ADR-0112), answered under the id asked. */
  async list(romId?: number): Promise<SaveRecord[]> {
    const ids = await currentIds(this.kv);
    const wanted = romId === undefined ? undefined : ids.of(romId);
    const out: SaveRecord[] = [];
    for (const id of await this.ids()) {
      const record = await this.read(id, ids);
      if (!record) continue;
      if (wanted !== undefined && record.romId !== wanted) continue;
      out.push(romId === undefined ? record : { ...record, romId });
    }
    return out.sort(newestFirst);
  }

  /**
   * Store an uploaded save, as RomM's `add_save` does.
   *
   * **With a slot, an upload is a new version** (ADR-0113): it is named with its date and the versions
   * before it stay, up to `keep` of them, so a client can go back to one. Bytes the slot already holds
   * are not stored again; that version becomes the newest. **Without one it replaces** the save of the
   * same name, keeping its id and `createdAt`.
   */
  async put(input: Keepable & {
    romId: number;
    fileName: string;
    emulator?: string;
    slot?: string;
    /** The versions the client asks the slot to keep (`autocleanup_limit`). */
    keep?: number;
    /** The uploading device: a new save's origin, as in RomM, where replaced bytes leave the origin be. */
    deviceId?: string;
    now?: () => Date;
  }): Promise<SaveRecord> {
    // Filed under the game's current id, answered under the one the client sent (ADR-0112).
    const romId = (await currentIds(this.kv)).of(input.romId);
    return { ...(await this.putCurrent({ ...input, romId })), romId: input.romId };
  }

  private async putCurrent(input: Parameters<SaveStore["put"]>[0]): Promise<SaveRecord> {
    const fileName = storedName(input.fileName);
    if (fileName === null) throw new SaveError("a save needs a file name");
    if (!Number.isInteger(input.romId) || input.romId <= 0) {
      throw new SaveError("a save needs a positive rom id");
    }
    const named = (input.slot ?? "").trim();
    const slot = named || DEFAULT_SLOT;
    const emulator = (input.emulator ?? "").trim();
    const at = (input.now?.() ?? new Date()).toISOString();
    const content = await this.described(input);
    const all = await this.list();
    const mine = all.filter((record) => record.romId === input.romId);

    if (named === "") {
      const existing = mine.find((record) => record.fileName === fileName && record.slot === slot);
      return await this.write(content, existing ?? null, { romId: input.romId, fileName, emulator, slot, at }, input.deviceId);
    }

    const lineage = lineageOf({ romId: input.romId, slot, emulator, fileName });
    const versions = mine.filter((record) => lineageOf(record) === lineage);
    const head = versions[0];
    const same = versions.find((record) => record.contentHash === content.md5);
    // The newest version sent again keeps its time, so no other device reads it as news.
    if (same !== undefined && same === head && (await this.kept.has(same.blob))) return same;
    // A version is newer than the last by its time alone, so two in one millisecond must differ.
    const after = head !== undefined && at <= head.updatedAt ? new Date(Date.parse(head.updatedAt) + 1).toISOString() : at;
    const record =
      same === undefined
        ? await this.write(content, null, { romId: input.romId, fileName: versionName(fileName, after), emulator, slot, at: after }, input.deviceId)
        : await this.goBack(same, after, content, input.deviceId);
    const now = [record, ...all.filter((other) => other.id !== record.id)].sort(newestFirst);
    await this.prune(now, lineage, Math.min(MAX_SLOT_VERSIONS, Math.max(1, input.keep ?? MAX_SLOT_VERSIONS)));
    return record;
  }

  /** Replace one save's bytes, keeping its id, name, slot and emulator (RomM's `update_save`). Null when it is gone. */
  async replace(id: number, input: Keepable & { deviceId?: string; now?: () => Date }): Promise<SaveRecord | null> {
    const existing = await this.get(id);
    if (!existing) return null;
    const { romId, fileName, emulator, slot } = existing;
    return await this.write(await this.described(input), existing, { romId, fileName, emulator, slot, at: (input.now?.() ?? new Date()).toISOString() }, input.deviceId);
  }

  /** Make an earlier version the newest: its record, at a new time. Its bytes are kept again should they be gone. */
  private async goBack(version: SaveRecord, at: string, content: NonNullable<ReturnType<typeof describe>>, deviceId: string | undefined): Promise<SaveRecord> {
    const { writtenBy: _, ...rest } = version;
    const record: SaveRecord = { ...rest, updatedAt: at, ...(deviceId === undefined ? {} : { writtenBy: deviceId }) };
    try {
      if (await this.kept.rewrite(this.prefix() + version.id, JSON.stringify(record), version.blob)) return record;
    } catch (caught) {
      throw await this.refusal(caught);
    }
    const { romId, fileName, emulator, slot } = version;
    return await this.write(content, version, { romId, fileName, emulator, slot, at }, deviceId);
  }

  /** What an upload holds, refused when it is empty or too large. */
  private async described(input: Keepable): Promise<NonNullable<ReturnType<typeof describe>>> {
    const content = describe(input, contentHash);
    if (content === null || content.size === 0) throw new SaveError("a save must contain bytes");
    if (content.size > MAX_SAVE_BYTES) {
      throw new SaveError(`a save may be at most ${MAX_SAVE_BYTES} bytes and this one is ${content.size}.`, 413);
    }
    const zip = input.staged === undefined ? null : await zipHash(this.host, input.staged);
    return zip === null ? content : { ...content, md5: zip };
  }

  /**
   * Keep the bytes and write the record: over `existing`, else as a new save. A staged upload is
   * promoted rather than written again, and its MD5 is Ether's.
   *
   * **No budget of the plugin's own** (ADR-0056). Saves and states share Ether's durable
   * namespace, and Ether refuses what does not fit; states and screenshots stop short of it to leave
   * saves room (`STATE_BUDGET_BYTES`). A replacement is stored before the old copy is dropped, so it
   * needs room beside it for a moment: losing neither copy matters more than the last few MiB. When
   * there is no room, superseded versions go before a save is refused.
   */
  private async write(
    content: NonNullable<ReturnType<typeof describe>>,
    existing: SaveRecord | null,
    fields: Pick<SaveRecord, "romId" | "fileName" | "emulator" | "slot"> & { at: string },
    deviceId?: string,
  ): Promise<SaveRecord> {
    const { at, ...named } = fields;
    const id = existing?.id ?? unusedId(await this.kv.list(RECORD_PREFIX));
    const origin = existing === null ? deviceId : existing.originDeviceId;
    const record = (blob: string): SaveRecord => ({
      id,
      viewer: this.viewer,
      ...named,
      size: content.size,
      contentHash: content.md5,
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
      blob,
      ...(origin === undefined ? {} : { originDeviceId: origin }),
      ...(deviceId === undefined ? {} : { writtenBy: deviceId }),
    });
    try {
      const [blob] = await this.kept.write({
        key: this.prefix() + id,
        files: [{ name: named.fileName, from: content.from }],
        record: ([ref]) => JSON.stringify(record(ref!)),
        ...(existing === null ? {} : { was: [existing.blob] }),
        makeRoom: async () => await this.makeRoom(content.size, existing?.id),
      });
      return record(blob!);
    } catch (caught) {
      throw await this.refusal(caught);
    }
  }

  /** What a write that failed is answered with. */
  private async refusal(caught: unknown): Promise<unknown> {
    if (caught instanceof RecordsFull) return new SaveError("the plugin's storage has no room for another record. Delete a save or a state to make room.", 507);
    if (!(caught instanceof BytesRefused)) return caught;
    const refusal = await durableRefusal(this.host, caught, "save");
    return new SaveError(refusal.message, refusal.status);
  }

  /** The superseded versions among this viewer's saves, oldest first: never a lineage's newest, never a save without versions. */
  private superseded(records: readonly SaveRecord[]): SaveRecord[] {
    const newest = new Set<string>();
    const out: SaveRecord[] = [];
    for (const record of records) {
      const lineage = lineageOf(record);
      if (!newest.has(lineage)) newest.add(lineage);
      else if (untaggedName(record.fileName) !== record.fileName) out.push(record);
    }
    return out.reverse();
  }

  /** Drop a lineage's versions past `keep`, then the viewer's oldest superseded ones past {@link MAX_SUPERSEDED}. */
  private async prune(records: readonly SaveRecord[], lineage: string, keep: number): Promise<void> {
    const old = this.superseded(records);
    const own = old.filter((record) => lineageOf(record) === lineage);
    const dropped = own.slice(0, Math.max(0, own.length - (keep - 1)));
    const rest = old.filter((record) => !dropped.includes(record));
    await this.dropSuperseded([...dropped, ...rest.slice(0, Math.max(0, rest.length - MAX_SUPERSEDED))], records);
  }

  /**
   * Drop the oldest superseded versions until `size` more bytes fit Ether's quota, answering the refs they
   * named. **Nothing goes unless enough can**: an upload that is refused all the same must not cost the slot
   * its history. A version whose bytes another record names frees nothing, so it is no help.
   */
  private async makeRoom(size: number, except: number | undefined): Promise<string[]> {
    const usage = await Promise.resolve(this.host.cache.usage({ durable: true })).catch(() => null);
    if (usage === null) return [];
    let bytes = usage.bytes + size - usage.quotaBytes;
    let files = usage.files + 1 - usage.quotaFiles;
    if (bytes <= 0 && files <= 0) return [];
    const records = await this.list();
    const old = this.superseded(records).filter((record) => record.id !== except);
    const naming = await this.kept.records.naming(new Set(old.map((record) => record.blob)));
    const named = new Map([...naming].map(([ref, keys]) => [ref, keys.length]));
    const going: SaveRecord[] = [];
    for (const record of old) {
      if (bytes <= 0 && files <= 0) break;
      const others = (named.get(record.blob) ?? 1) - 1;
      named.set(record.blob, others);
      going.push(record);
      if (others > 0) continue;
      bytes -= record.size;
      files -= 1;
    }
    if (bytes > 0 || files > 0) return [];
    // Those that turn out to share their bytes with a record that stays need not go.
    const useful = going.filter((record) => named.get(record.blob) === 0);
    await this.dropSuperseded(useful, records);
    return useful.map((record) => record.blob);
  }

  /**
   * Drop versions that `among`, as listed a moment ago, shows superseded. Each is looked at again with every
   * writer waiting (`KeptBytes.clearing`): one that a device has gone back to since is spared, and so is one
   * whose successors are all gone.
   */
  private async dropSuperseded(versions: readonly SaveRecord[], among: readonly SaveRecord[]): Promise<void> {
    if (versions.length === 0) return;
    await this.kept.clearing(async (may) => {
      const held = new Set(await this.ids());
      for (const version of versions) {
        const now = await this.get(version.id);
        const successor = among.some((other) => held.has(other.id) && lineageOf(other) === lineageOf(version) && newestFirst(other, version) < 0);
        if (now !== null && now.updatedAt === version.updatedAt && successor) await this.drop(version, may);
      }
    });
  }

  async remove(id: number): Promise<boolean> {
    const record = await this.get(id);
    if (!record) return false;
    await this.drop(record);
    return true;
  }

  /** Delete a save, if it still `may` be once its bytes are noted. */
  private async drop(record: SaveRecord, may: () => boolean = () => true): Promise<void> {
    await this.kept.drop([record.blob], async () => {
      if (may()) await forgetSave(this.kv, this.prefix() + record.id);
    });
  }

  /** A game's saves by slot, each with its newest: what a client asks before syncing. */
  async summary(romId: number): Promise<{ total: number; slots: Array<{ slot: string; count: number; latest: SaveRecord }> }> {
    const mine = await this.list(romId);
    const bySlot = new Map<string, { slot: string; count: number; latest: SaveRecord }>();
    // Newest first, so a slot's first save is its latest.
    for (const record of mine) {
      const entry = bySlot.get(record.slot);
      if (entry === undefined) bySlot.set(record.slot, { slot: record.slot, count: 1, latest: record });
      else entry.count += 1;
    }
    return { total: mine.length, slots: [...bySlot.values()].sort((a, b) => a.slot.localeCompare(b.slot)) };
  }

  private prefix(): string {
    return `${RECORD_PREFIX}${this.viewer}:`;
  }
}

/** Delete the save under a key, with its sync marks. Nothing for a key that is no save's. */
export async function forgetSave(kv: KvService, key: string): Promise<void> {
  if (!key.startsWith(RECORD_PREFIX)) return;
  await kv.delete(key);
  await dropMarks(kv, key.slice(RECORD_PREFIX.length, key.lastIndexOf(":")), idIn(key));
}

/** Every viewer's saves, each with the durable ref it names. */
export async function savedBlobs(kv: KvService): Promise<Naming[]> {
  const out: Naming[] = [];
  for (const key of await kv.list(RECORD_PREFIX)) {
    const record = parseRecord(await kv.get(key));
    if (record !== null) out.push({ key, refs: [record.blob] });
  }
  return out;
}

function parseRecord(raw: string | null): SaveRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as SaveRecord;
    return typeof parsed.romId === "number" && typeof parsed.fileName === "string" && typeof parsed.blob === "string" ? parsed : null;
  } catch {
    return null;
  }
}
