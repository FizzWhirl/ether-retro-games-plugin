// Paired devices, and which saves each one has synced.
//
// A save's `device_syncs` was an empty list before this module existed, because
// inventing a device table would have been worse than admitting there was none. Now
// there is one, and it is built from what clients actually report.
//
// Two things here are protocol, not preference:
//
//   1. **A device is known by its id, its MAC address, or its host name with its platform**, as RomM
//      matches one (`get_device_by_fingerprint`), and never by its display name. Argosy names itself by
//      its model, so two handhelds of one model would be one device, and what one had synced would
//      hide the other's saves. A client that has lost its id is a new device, and the ones it left
//      behind go once a viewer holds {@link MAX_DEVICES}.
//   2. **The registration response carries `device_id` *and* `id`.** Grout's
//      `RegisterDevice` decodes only `device_id`, while `GET /api/devices/{id}` names
//      it `id` — the same noun spelled two ways. A response with only `id` registers
//      successfully and yields an empty device, which is silent and total.
//
// Sync marks are a key per save and device rather than a field on either, so two devices syncing one save
// at the same moment both keep theirs (ADR-0118).

import type { KvService } from "../host.ts";
import { utf8Encode, utf8Length } from "../sources/bytes.ts";
import { sha1Hex } from "../sources/sha1.ts";
import { MAX_KEY_BYTES, randomHex } from "./record-keys.ts";
import type { Viewer } from "./viewer.ts";
import { text } from "../text.ts";

/** A device as stored. */
export interface Device {
  id: string;
  name: string;
  platform: string;
  client: string;
  clientVersion: string;
  ipAddress: string;
  macAddress: string;
  hostname: string;
  /** `two_way` unless the client says otherwise. */
  syncMode: string;
  syncEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  /**
   * When the device last did something: registered, or sent any request that names it (RomM's `last_seen`,
   * `update_last_seen`). Moved by the first such request, then at most once per {@link LAST_SEEN_DEBOUNCE_MS}.
   */
  lastSeen: string;
  /**
   * The Ether viewer who owns the device: the `X-Ether-Viewer` of the request that registered it,
   * never anything the client sent. Never "": a request with no viewer registers nothing.
   */
  viewer: string;
}

/** How stale `lastSeen` may get before activity rewrites it: RomM debounces it the same way. */
export const LAST_SEEN_DEBOUNCE_MS = 10 * 60 * 1000;

/** A device used this recently is never forgotten to make room for another ({@link MAX_DEVICES}). */
export const RECENTLY_USED_MS = 24 * 60 * 60 * 1000;

/** What a device put back under its own id is called until it says ({@link DeviceStore.active}). */
const RESTORED_NAME = "Unnamed device";

/**
 * The longest prefix a device's id is a key's end after, before the viewer (`activity:v2:`,
 * `intake/play-sessions.ts`): an id that fits there fits everywhere.
 */
const LONGEST_KEY_BEFORE_ID = "activity:v2:";

/**
 * One device's record of having synced one save.
 *
 * The two hashes are RomM's sync baseline (`device_save_sync`): what the device held and what the
 * server held at the moment they agreed. Negotiation uses them to prove a side is *unchanged*
 * since then, which is what turns "both timestamps moved" from a conflict into an upload or a
 * download. Either may be absent, and absent proves nothing.
 */
export interface SyncMark {
  deviceId: string;
  lastSynced: string;
  /** The client's content hash at the last sync. */
  lastSyncHash?: string;
  /** The server's content hash at the last sync. */
  lastSyncServerHash?: string;
}

/** The shape RomM reports for a device. */
export interface DevicePayload {
  id: string;
  /** RomM spells the id twice; see the note at the top of this file. */
  device_id?: string;
  name: string;
  platform: string;
  client: string;
  client_version: string;
  ip_address: string;
  mac_address: string;
  hostname: string;
  sync_mode: string;
  sync_enabled: boolean;
  created_at: string;
  updated_at: string;
  last_seen: string | null;
}

// v3: each viewer's devices under their own keys, so an id one viewer holds is free to another and
// no answer tells whether anyone else holds it. A v2 record shared one namespace across viewers, so
// v2 is not read.
const DEVICE_PREFIX = "device:v3:";
/** `<viewer>:<saveId>:<the device id's hash>`: a device's id is its client's to choose, a key's length is not. */
const MARK_PREFIX = "save:v3:mark:";

/**
 * The devices one viewer keeps. Reinstalling a client makes a new one, so without a bound they would only
 * grow; past it the one unseen longest goes, but for those in use ({@link RECENTLY_USED_MS}). A device that
 * comes back is registered again ({@link DeviceStore.active}, `updateDevice`), and only its sync history is gone.
 */
export const MAX_DEVICES = 100;

export const DEFAULT_SYNC_MODE = "two_way";

/** The payload for `GET /api/devices/{id}`: the id is `id`. */
export function devicePayload(device: Device): DevicePayload {
  return {
    id: device.id,
    name: device.name,
    platform: device.platform,
    client: device.client,
    client_version: device.clientVersion,
    ip_address: device.ipAddress,
    mac_address: device.macAddress,
    hostname: device.hostname,
    sync_mode: device.syncMode,
    sync_enabled: device.syncEnabled,
    created_at: device.createdAt,
    updated_at: device.updatedAt,
    last_seen: device.lastSeen || null,
  };
}

/** The payload for registration, which must also carry `device_id`. */
export function registrationPayload(device: Device): DevicePayload {
  return { ...devicePayload(device), device_id: device.id };
}

/**
 * One viewer's devices.
 *
 * **Every store is one viewer's**, the request's (`Context.viewer`): `get`, `list`, `seen` and
 * `remove` see only that viewer's devices, as if no other existed, and `register` writes that viewer
 * as the owner. So another viewer's device answers RomM's not-found wherever a client names it (RomM
 * scopes devices by user the same way), and nothing a client sends names an owner. **Each viewer's ids are their own namespace**: a client
 * may ask for an id another viewer holds and get it, as it would an unheld one, so no answer says
 * whether anyone else holds an id.
 *
 * Sync marks are this viewer's too: a save is one viewer's (`intake/saves.ts`), and its marks are
 * filed under the same viewer, so no viewer reads or moves another's sync baseline.
 */
export class DeviceStore {
  private readonly kv: KvService;
  private readonly viewer: string;

  constructor(kv: KvService, viewer: Viewer) {
    this.kv = kv;
    this.viewer = viewer.id;
  }

  /** Whether Ether's KV can hold keys with this id: a client may name its own, up to 255 characters. */
  fits(id: string): boolean {
    return utf8Length(`${LONGEST_KEY_BEFORE_ID}${this.viewer}:${id}`) <= MAX_KEY_BYTES;
  }

  /** One of this viewer's devices, or null: another viewer's device is not there. */
  async get(id: string): Promise<Device | null> {
    if (!id) return null;
    const raw = await this.kv.get(this.key(id));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<Device>;
      if (typeof parsed.id !== "string" || parsed.id === "") return null;
      return {
        id: parsed.id,
        name: text(parsed.name),
        platform: text(parsed.platform),
        client: text(parsed.client),
        clientVersion: text(parsed.clientVersion),
        ipAddress: text(parsed.ipAddress),
        macAddress: text(parsed.macAddress),
        hostname: text(parsed.hostname),
        syncMode: text(parsed.syncMode) || DEFAULT_SYNC_MODE,
        syncEnabled: parsed.syncEnabled !== false,
        createdAt: text(parsed.createdAt),
        updatedAt: text(parsed.updatedAt),
        lastSeen: text(parsed.lastSeen),
        viewer: this.viewer,
      };
    } catch {
      return null;
    }
  }

  /** This viewer's devices, most recently updated first. */
  async list(): Promise<Device[]> {
    const out: Device[] = [];
    for (const key of await this.kv.list(this.key(""))) {
      const device = await this.get(key.slice(this.key("").length));
      if (device) out.push(device);
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /**
   * Register or update one of this viewer's devices, owned by this viewer.
   *
   * An explicit `id` is honoured, because a client that already has one should not be given a second,
   * **whoever else holds it**: this viewer's ids are their own. Without one, only this viewer's devices
   * are matched, by {@link sameMachine}.
   */
  async register(
    body: Record<string, unknown>,
    options: { now?: () => Date } = {},
  ): Promise<Device> {
    const at = (options.now?.() ?? new Date()).toISOString();
    const name = text(body.name);
    const platform = text(body.platform);
    const wanted = text(body.id) || text(body.device_id);

    const mac = text(body.mac_address) || text(body.macAddress);
    const hostname = text(body.hostname);
    const held = wanted ? await this.get(wanted) : null;
    // A client with an id says which device it is, so nothing else is matched.
    const others = held === null ? await this.list() : [];
    const existing = held ?? (wanted ? undefined : sameMachine(others, { mac, hostname, platform }));

    const device: Device = {
      id: existing?.id ?? (wanted || newId(this.viewer)),
      name,
      platform,
      client: text(body.client),
      clientVersion: text(body.client_version) || text(body.clientVersion),
      ipAddress: text(body.ip_address) || text(body.ipAddress),
      macAddress: mac,
      hostname,
      syncMode: text(body.sync_mode) || text(body.syncMode) || DEFAULT_SYNC_MODE,
      syncEnabled: existing?.syncEnabled ?? true,
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
      lastSeen: at,
      viewer: this.viewer,
    };

    await this.kv.put(this.key(device.id), JSON.stringify(device));
    if (!existing) await this.forgetPast(others, MAX_DEVICES - 1, Date.parse(at));
    return device;
  }

  /** Remove the devices unseen longest until `keep` are left, or all left are in use. */
  private async forgetPast(devices: readonly Device[], keep: number, now: number): Promise<void> {
    if (devices.length <= keep) return;
    // Registering is not using: an app reinstalled over and over leaves only registrations behind.
    const inUse = (device: Device): boolean => wasUsed(device) && now - Date.parse(device.lastSeen) < RECENTLY_USED_MS;
    const oldest = devices.filter((device) => !inUse(device)).sort((a, b) => a.lastSeen.localeCompare(b.lastSeen));
    for (const device of oldest.slice(0, devices.length - keep)) await this.remove(device.id);
  }

  /**
   * The device did something now: move `lastSeen`, unless it moved within the debounce window, so a
   * heartbeat every 90 seconds does not rewrite the record each time. Null for an unknown device.
   */
  async seen(id: string, now: Date = new Date()): Promise<Device | null> {
    const device = await this.get(id);
    if (!device) return null;
    const last = Date.parse(device.lastSeen);
    if (wasUsed(device) && now.getTime() - last < LAST_SEEN_DEBOUNCE_MS) return device;
    try {
      await this.kv.put(this.key(device.id), JSON.stringify({ ...device, lastSeen: now.toISOString() }));
    } catch (caught) {
      // Not worth the request that brought the device here.
      console.log(`[devices] a device's last use was not noted: ${messageOf(caught)}`);
    }
    return device;
  }

  /**
   * The device a save or a sync names, marked {@link seen}; null for an unknown one.
   *
   * **An id given out here is put back when its device is gone**: forgotten past {@link MAX_DEVICES}, or
   * removed by a person. Grout 5.4.1 keeps its id for good and registers only when it has none
   * (`ui/device_registration.go`), so RomM's 404 would end its save sync until someone cleared its settings.
   * It comes back with no name, no history, and nothing it could not have had by registering.
   */
  async active(id: string, now: Date = new Date()): Promise<Device | null> {
    return (await this.seen(id, now)) ?? (GIVEN_ID.test(id) ? await this.register({ id, name: RESTORED_NAME }, { now: () => now }) : null);
  }

  /** Remove a device and its sync marks, as RomM's delete cascades to its syncs. */
  async remove(id: string): Promise<boolean> {
    if (!(await this.get(id))) return false;
    await this.kv.delete(this.key(id));
    for (const key of await this.markKeysOf(id)) await this.kv.delete(key);
    return true;
  }

  /**
   * {@link markSynced} beside a write that already happened: a mark that cannot be stored, for want of room,
   * is logged and never fails it. The writer needs none ({@link writersMark}).
   */
  async markBeside(saveId: number, deviceId: string, options: { syncedAt: string; clientHash?: string; serverHash?: string }): Promise<void> {
    try {
      await this.markSynced(saveId, deviceId, options);
    } catch (caught) {
      console.log(`[saves] a device's sync of save ${saveId} was not noted: ${messageOf(caught)}`);
    }
  }

  /**
   * Record that a device synced a save.
   *
   * `syncedAt` is the version the device now holds — RomM records the save's `updated_at`, not the
   * wall clock, so a later server write is "newer than the last sync" by construction. The hashes
   * are the baseline negotiation compares against (see `SyncMark`); an empty one is stored as
   * absent.
   */
  async markSynced(
    saveId: number,
    deviceId: string,
    options: { now?: () => Date; syncedAt?: string; clientHash?: string; serverHash?: string } = {},
  ): Promise<void> {
    if (!deviceId) return;
    const at = options.syncedAt || (options.now?.() ?? new Date()).toISOString();
    const mark: SyncMark = { deviceId, lastSynced: at };
    const clientHash = cleanHash(options.clientHash);
    const serverHash = cleanHash(options.serverHash);
    if (clientHash) mark.lastSyncHash = clientHash;
    if (serverHash) mark.lastSyncServerHash = serverHash;
    await this.kv.put(this.markKey(saveId, deviceId), JSON.stringify(mark));
  }

  /** What one device last synced of a save, or null. */
  async mark(save: MarkedSave, deviceId: string): Promise<SyncMark | null> {
    if (deviceId === "") return null;
    const mark = parseMark(await this.kv.get(this.markKey(save.id, deviceId)));
    return save.writtenBy === deviceId ? writersMark(save, mark ?? undefined) : mark;
  }

  /** Every device that has synced a save, most recent first. */
  async syncedBy(save: MarkedSave): Promise<SyncMark[]> {
    return (await this.syncedByEach([save])).get(save.id) ?? [];
  }

  /** {@link syncedBy} for several saves, in one listing. */
  async syncedByEach(saves: readonly MarkedSave[]): Promise<Map<number, SyncMark[]>> {
    const wanted = new Map(saves.map((save) => [save.id, [] as SyncMark[]]));
    if (wanted.size === 0) return wanted;
    const only = saves.length === 1 ? `${saves[0]!.id}:` : "";
    for (const key of await this.kv.list(this.marksPrefix() + only)) {
      const marks = wanted.get(this.savedIn(key));
      if (marks === undefined) continue;
      const mark = parseMark(await this.kv.get(key));
      if (mark !== null) marks.push(mark);
    }
    for (const save of saves) {
      const marks = wanted.get(save.id)!;
      const at = marks.findIndex((mark) => mark.deviceId === save.writtenBy);
      const own = writersMark(save, marks[at]);
      if (own !== null) marks.splice(at < 0 ? marks.length : at, 1, own);
    }
    for (const marks of wanted.values()) marks.sort((a, b) => b.lastSynced.localeCompare(a.lastSynced));
    return wanted;
  }

  /** What one device has synced of these saves, by save id: the baseline of its next negotiation. */
  async marksOf(deviceId: string, saves: readonly MarkedSave[] = []): Promise<Map<number, SyncMark>> {
    const out = new Map<number, SyncMark>();
    for (const key of await this.markKeysOf(deviceId)) {
      const mark = parseMark(await this.kv.get(key));
      if (mark !== null) out.set(this.savedIn(key), mark);
    }
    for (const save of saves) {
      const own = save.writtenBy === deviceId ? writersMark(save, out.get(save.id)) : null;
      if (own !== null) out.set(save.id, own);
    }
    return out;
  }

  private async markKeysOf(deviceId: string): Promise<string[]> {
    const end = `:${deviceHash(deviceId)}`;
    return (await this.kv.list(this.marksPrefix())).filter((key) => key.endsWith(end));
  }

  private marksPrefix(): string {
    return `${MARK_PREFIX}${this.viewer}:`;
  }

  private markKey(saveId: number, deviceId: string): string {
    return `${this.marksPrefix()}${saveId}:${deviceHash(deviceId)}`;
  }

  /** The save a mark's key is about. */
  private savedIn(key: string): number {
    return Number.parseInt(key.slice(this.marksPrefix().length), 10);
  }

  private key(id: string): string {
    return `${DEVICE_PREFIX}${this.viewer}:${id}`;
  }
}

/**
 * The device a client with no id is, by what a machine has of its own: its MAC address, else its host name
 * on its platform. The display name is not one of them: a person types it, or two of one model share it.
 */
function sameMachine(devices: readonly Device[], of: { mac: string; hostname: string; platform: string }): Device | undefined {
  const byMac = of.mac === "" ? undefined : devices.find((device) => device.macAddress === of.mac);
  if (byMac !== undefined) return byMac;
  if (of.hostname === "" || of.platform === "") return undefined;
  return devices.find((device) => device.hostname === of.hostname && device.platform === of.platform);
}

/** A save, as far as who synced it goes (`SaveRecord`). */
interface MarkedSave {
  id: number;
  updatedAt: string;
  contentHash: string;
  writtenBy?: string;
}

/**
 * What the device that wrote a save has synced of it: that version, which its record says, unless its own
 * mark is as new. So an upload whose mark found no room does not conflict with itself when it is sent again.
 */
function writersMark(save: MarkedSave, mark: SyncMark | undefined): SyncMark | null {
  if (save.writtenBy === undefined || (mark !== undefined && Date.parse(mark.lastSynced) >= Date.parse(save.updatedAt))) return mark ?? null;
  return { deviceId: save.writtenBy, lastSynced: save.updatedAt, lastSyncHash: save.contentHash, lastSyncServerHash: save.contentHash };
}

/** Whether a device has sent anything since it was registered. */
function wasUsed(device: Device): boolean {
  return device.lastSeen !== device.createdAt && device.lastSeen !== "";
}

function messageOf(caught: unknown): string {
  return (caught instanceof Error ? caught.message : String(caught)).slice(0, 160);
}

/** Hex characters of a new device id: 128 bits. */
const NEW_ID_HEX = 32;

/** An id {@link newId} gave out. */
const GIVEN_ID = new RegExp(`^dev-[0-9a-f]{${NEW_ID_HEX}}$`);

/**
 * A new device id: random, so it says nothing of how many devices anyone holds, and cannot be guessed
 * (RomM's own are UUIDs). Not a credential: a device answers only its own viewer, so an id guessed or
 * learnt is still not found.
 */
function newId(viewer: string): string {
  return `dev-${randomHex(viewer).slice(0, NEW_ID_HEX)}`;
}

/** A device id as a mark's key carries it. */
function deviceHash(deviceId: string): string {
  return sha1Hex(utf8Encode(deviceId));
}

/** Forget every device's mark on a save, when the save goes. */
export async function dropMarks(kv: KvService, viewer: string, saveId: number): Promise<void> {
  for (const key of await kv.list(`${MARK_PREFIX}${viewer}:${saveId}:`)) await kv.delete(key);
}

function parseMark(raw: string | null): SyncMark | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SyncMark>;
    if (typeof parsed.deviceId !== "string") return null;
    const mark: SyncMark = { deviceId: parsed.deviceId, lastSynced: text(parsed.lastSynced) };
    const clientHash = cleanHash(parsed.lastSyncHash);
    const serverHash = cleanHash(parsed.lastSyncServerHash);
    if (clientHash) mark.lastSyncHash = clientHash;
    if (serverHash) mark.lastSyncServerHash = serverHash;
    return mark;
  } catch {
    return null;
  }
}

/**
 * A device id to display name map, for the save payload.
 *
 * One list read rather than one get per mark: a save's marks are usually zero or one,
 * but the list is small and a per-mark lookup would multiply host calls on a route a
 * client polls.
 */
export async function syncDeviceNames(devices: DeviceStore): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const device of await devices.list()) names.set(device.id, device.name);
  return names;
}

/**
 * A hash worth storing, or `""`.
 *
 * RomM keeps an over-long hash as unknown rather than truncating it (`device_save_sync_handler`),
 * because a truncated hash would compare unequal to everything and read as "changed".
 */
function cleanHash(value: unknown): string {
  const hash = text(value).toLowerCase();
  return hash.length > 0 && hash.length <= 128 ? hash : "";
}
