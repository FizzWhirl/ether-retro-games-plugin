// A device paired through Ether, and the record the plugin keeps for it.
//
// Grout and Argosy sign in by RomM's device flow; Ether carries it as Quick Connect (ether#1371). A
// pairing request may make exactly one host call, and it must be the pairing call: KV is refused
// (`docs/upstream/contract.md`, "Device pairing on a token adapter"). So nothing can be stored while
// a device pairs, and yet Argosy keeps the token's `device_id` as its registration and negotiates
// saves with it without ever registering (`RomMConnectionManager.finalizeDeviceAuth`; ADR-0026).
//
// So **the device travels with the codes**. The device code the client polls with is Ether's secret
// and the device's description; the `device_id` answered with the token is that description again,
// under {@link PAIRED_PREFIX}, and a tag drawn from the secret. The record is written on the client's
// first signed-in request that names the id ({@link adoptPairedDevice}), for that request's viewer.
//
// **The tag makes the id this pairing's, and unguessable.** From the description alone,
// two identical handhelds paired by two viewers shared one id, and any viewer could name it first and
// own the record. The secret is Ether's 32 random bytes, seen only by the polling device, so the id
// is known only to the device it was answered to; pairing again gives a new id and a new record.

import type { KvService } from "../host.ts";
import { base64Decode, base64Encode, utf8Decode, utf8Encode, utf8Length } from "../sources/bytes.ts";
import { sha1Hex } from "../sources/sha1.ts";
import { DeviceStore, type Device } from "./devices.ts";
import type { Viewer } from "./viewer.ts";

/** What a device said about itself when it asked to pair. */
export interface PairingDescription {
  name: string;
  platform: string;
  client: string;
  version: string;
}

/** The prefix of a device id handed out at pairing. */
export const PAIRED_PREFIX = "paired-";

/**
 * Each field's longest kept form, in bytes as it is written into the id: the id is part of a KV key, and
 * Ether refuses one over 256 bytes, which a name of 48 Japanese characters passed.
 */
const FIELD_LIMITS: Record<keyof PairingDescription, number> = { name: 48, platform: 24, client: 24, version: 24 };

/** A device description as URL-safe text: what follows `.` in a device code and the prefix in an id. */
export function describeDevice(device: PairingDescription): string {
  const fields = (Object.keys(FIELD_LIMITS) as Array<keyof PairingDescription>).map((key) => {
    let kept = "";
    for (const char of device[key].trim()) {
      if (utf8Length(JSON.stringify(kept + char)) - 2 > FIELD_LIMITS[key]) break;
      kept += char;
    }
    return kept;
  });
  return base64Encode(utf8Encode(JSON.stringify(fields))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The description {@link describeDevice} wrote, or null for text it did not write. */
export function readDescription(text: string): PairingDescription | null {
  if (text === "" || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const fields = JSON.parse(utf8Decode(base64Decode(text.replace(/-/g, "+").replace(/_/g, "/")))) as unknown;
    if (!Array.isArray(fields) || fields.length !== 4 || !fields.every((field) => typeof field === "string")) return null;
    const [name, platform, client, version] = fields as string[];
    return { name: name!, platform: platform!, client: client!, version: version! };
  } catch {
    return null;
  }
}

/** The device code a client polls with: Ether's secret, then the device. */
export function deviceCode(secret: string, device: PairingDescription): string {
  return `${secret}.${describeDevice(device)}`;
}

/** A device code split back into Ether's secret and the device, or null for one never handed out. */
export function readDeviceCode(code: string): { secret: string; device: PairingDescription } | null {
  const dot = code.indexOf(".");
  if (dot <= 0) return null;
  const device = readDescription(code.slice(dot + 1));
  return device === null ? null : { secret: code.slice(0, dot), device };
}

/** Hex characters of the tag: 128 bits of the secret's SHA-1, so the secret itself never travels. */
const TAG_LENGTH = 32;

/** The device id answered with the token: the device, then this pairing's tag. */
export function pairedDeviceId(secret: string, device: PairingDescription): string {
  return `${PAIRED_PREFIX}${describeDevice(device)}.${sha1Hex(utf8Encode(secret)).slice(0, TAG_LENGTH)}`;
}

/** The device a paired id describes, or null for an id {@link pairedDeviceId} did not write. */
export function readPairedId(id: string): PairingDescription | null {
  if (!id.startsWith(PAIRED_PREFIX)) return null;
  const rest = id.slice(PAIRED_PREFIX.length);
  const dot = rest.lastIndexOf(".");
  if (dot <= 0 || !new RegExp(`^[0-9a-f]{${TAG_LENGTH}}$`).test(rest.slice(dot + 1))) return null;
  return readDescription(rest.slice(0, dot));
}

/**
 * The paired device id a signed-in request names, or "": in the `device_id` query (save uploads),
 * the path (`/api/devices/{id}`), or a JSON body's `device_id` (negotiation, heartbeats). Only an id
 * under {@link PAIRED_PREFIX} counts, so an ordinary request costs no read.
 */
export function pairedIdNamed(request: { route: string; deviceIdQuery: string; json: () => string }): string {
  const named = (id: string): string => (id.startsWith(PAIRED_PREFIX) ? id : "");
  const fromQuery = named(request.deviceIdQuery.trim());
  if (fromQuery !== "") return fromQuery;
  const path = /^\/api\/devices\/([^/]+)/.exec(request.route);
  if (path) return named(path[1]!);
  const body = request.json();
  if (!body.includes(PAIRED_PREFIX)) return "";
  try {
    const parsed = JSON.parse(body) as { device_id?: unknown };
    return typeof parsed?.device_id === "string" ? named(parsed.device_id.trim()) : "";
  } catch {
    return "";
  }
}

/**
 * Register a device paired through Ether the first time a signed-in request names its id, for that
 * request's viewer. Any other id, or one this viewer already holds, is left alone; null then. Another viewer holding the id changes nothing: each viewer's ids are their own
 * (`DeviceStore`).
 */
export async function adoptPairedDevice(kv: KvService, id: string, viewer: Viewer): Promise<Device | null> {
  const device = readPairedId(id);
  if (device === null) return null;
  const store = new DeviceStore(kv, viewer);
  if (!store.fits(id) || (await store.get(id))) return null;
  return store.register({ id, name: device.name, platform: device.platform, client: device.client, client_version: device.version });
}
