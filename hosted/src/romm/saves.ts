// The RomM save endpoints, over the KV-backed save store.
//
// RomM's save surface is how a client syncs its own save files, so the rules that
// matter are the protocol's, not ours:
//
//   * **`GET /api/saves` filters, it does not page into the void.** `rom_id`,
//     `emulator` and `device_id` are the filters a client sends, and `limit`/`offset`
//     bound the answer.
//   * **A list is a bare array.** RomM's `get_saves` returns `list[SaveSchema]`; Grout's
//     `decodeSaveList` refuses anything but a top-level array and Argosy decodes
//     `List<RomMSave>`. This route once answered an `{items, total}` envelope on the belief
//     that RomM did, which neither client could read.
//   * **`/content` is the bytes, and it is what `download_path` points at.** RomM answers a
//     `FileResponse`, and both clients write the body straight to the save file.
//   * **`/summary` answers before a sync decides to do anything.** It is per-`rom_id`
//     and reports slots, not files.
//   * **A save is not a ROM.** A missing save is a 404 for that save; a bad upload is
//     a 400 naming the field. Neither is a 503, because nothing here is unavailable.
//
// A `PATCH /api/saves/{id}` is deliberately absent: RomM has one and it renames a
// file, and this store keys on the name, so a rename is a put plus a delete. Doing
// that silently would be worse than not offering it.

import { partSize, type Keepable } from "../intake/durable.ts";
import { saveStore } from "../intake/keepsakes.ts";
import { withClientPaths } from "./discs.ts";
import { DEFAULT_SLOT, SaveError, SaveStore, savePayload, storedName, type SaveRecord } from "../intake/saves.ts";
import { DeviceStore, devicePayload, registrationPayload, syncDeviceNames } from "../intake/devices.ts";
import { error, json, type Response } from "../http.ts";
import type { Context } from "./routes.ts";
import { text } from "../text.ts";
import type { StagedFile } from "../host.ts";
import { base64Decode, utf8Decode } from "../sources/bytes.ts";
import { platformId } from "./payload.ts";
import { CatalogueUnavailable } from "../catalogue.ts";
import { currentIds } from "../sources/former-ids.ts";

const MAX_PAGE = 500;

/** `GET /api/saves` — the saves a client should compare against its own. */
export async function saves(ctx: Context): Promise<Response> {
  const store = saveStore(ctx.host, ctx.viewer);
  const romId = intParam(ctx.query.get("rom_id") ?? undefined);
  const emulator = (ctx.query.get("emulator") ?? "").trim().toLowerCase();
  // **RomM does not page this list**, and neither client sends `limit`: a capped default would
  // hide the oldest saves from a client that reads the answer as everything the server holds. So
  // `limit`/`offset` bound the answer only when asked for; the store's 32 MiB cap bounds the rest.
  const asked = intParam(ctx.query.get("limit") ?? undefined);
  const limit = asked === null ? Number.MAX_SAFE_INTEGER : Math.min(MAX_PAGE, Math.max(1, asked));
  const offset = Math.max(0, intParam(ctx.query.get("offset") ?? undefined) ?? 0);

  let records = await store.list(romId ?? undefined);
  if (emulator) records = records.filter((record) => record.emulator.toLowerCase() === emulator);
  // `rom_ids` narrows to a known set, as RomM's `narrow_rom_id_scope` does. Grout repeats the key for
  // each game (`maxSaveROMIDs` at a time) and takes a short answer as complete.
  const romIds = idList(ctx.query.getAll("rom_ids"))
    .map((part) => Number.parseInt(part, 10))
    .filter((value) => Number.isSafeInteger(value));
  if (romIds.length > 0) {
    const ids = await currentIds(ctx.host.kv);
    const wanted = new Set(romIds.map((id) => ids.of(id)));
    records = records.filter((record) => wanted.has(ids.of(record.romId)));
  }
  // **`platform_id` was ignored**, so Argosy's per-platform save listing got every save. A save
  // knows its game, not its platform, so each game is looked up; the store holds at most a few
  // hundred saves, and a game the catalogue no longer has belongs to no platform.
  const platform = intParam(ctx.query.get("platform_id") ?? undefined);
  if (platform !== null) {
    const kept: SaveRecord[] = [];
    const slugs = new Map<number, string | null>();
    for (const record of records) {
      if (!slugs.has(record.romId)) {
        let slug: string | null;
        try {
          slug = (await ctx.catalogue.item(record.romId))?.platformSlug ?? null;
        } catch (caught) {
          // A game whose platform index is being rebuilt still belongs to that platform, and the
          // error says which (ADR-0028); dropping its saves from the list would be a wrong answer.
          if (!(caught instanceof CatalogueUnavailable) || caught.slugs.length !== 1) throw caught;
          slug = caught.slugs[0]!;
        }
        slugs.set(record.romId, slug);
      }
      const slug = slugs.get(record.romId);
      if (slug != null && platformId(slug) === platform) kept.push(record);
    }
    records = kept;
  }

  const page = records.slice(offset, offset + limit);
  const devices = new DeviceStore(ctx.host.kv, ctx.viewer);
  const names = await syncDeviceNames(devices);
  const current = (ctx.query.get("device_id") ?? "").trim();
  const syncs = await devices.syncedByEach(page);
  const items = page.map((record) => payloadFor(ctx, record, { syncs: syncs.get(record.id) ?? [], deviceNames: names, currentDevice: current }));
  return json(200, items);
}

/** The ids in a repeated query key, each value one id or a comma-separated list. */
export function idList(values: readonly string[]): string[] {
  return values.join(",").split(/[,\s]+/).filter((part) => part !== "");
}

/** One save as this request's client can fetch it (`withClientPaths`). */
function payloadFor(ctx: Context, record: SaveRecord, options?: Parameters<typeof savePayload>[1]): ReturnType<typeof savePayload> {
  return withClientPaths(ctx.headers, savePayload(record, options));
}

/**
 * `POST /api/saves` — upload a save.
 *
 * Three body shapes (see `parseUpload`): multipart, which is what Grout and Argosy send; raw bytes with the name in the query; and JSON with
 * base64. A body without bytes is a 400 that names what was missing rather than a 500 from a
 * failed decode. From a device, RomM's `overwrite` rule applies (`overwriteConflict`).
 */
export async function uploadSave(ctx: Context): Promise<Response> {
  const store = saveStore(ctx.host, ctx.viewer);
  const parsed = parseUpload(ctx);
  if ("detail" in parsed) return error(400, parsed.detail);

  // **An upload from a syncing device records that device's baseline**, as RomM's `add_save` does
  // (`_record_device_sync`): the version it now shares with the server, and the hash it reported.
  // Without it the next negotiation has no history, compares timestamps, finds the server copy
  // newer (it was written after the file) and plans a download of the save just uploaded.
  // An unknown device is refused before anything is stored, as RomM's `_resolve_device` does.
  const deviceId = (ctx.query.get("device_id") ?? "").trim();
  const devices = new DeviceStore(ctx.host.kv, ctx.viewer);
  if (deviceId && !(await devices.active(deviceId))) return error(404, `Device with ID ${deviceId} not found`);
  if (deviceId && !boolParam(ctx.query.get("overwrite"))) {
    const conflict = await overwriteConflict(store, devices, deviceId, parsed);
    if (conflict !== null) return error(409, conflict);
  }

  try {
    const record = await store.put({
      romId: parsed.romId,
      fileName: parsed.fileName,
      ...parsed.content,
      ...(parsed.emulator === undefined ? {} : { emulator: parsed.emulator }),
      ...(parsed.slot === undefined ? {} : { slot: parsed.slot }),
      ...slotKeep(ctx),
      ...(deviceId === "" ? {} : { deviceId }),
    });
    if (deviceId) {
      await devices.markBeside(record.id, deviceId, {
        syncedAt: record.updatedAt,
        // The client's own hash when it sent one; the stored bytes are what it uploaded otherwise.
        clientHash: (ctx.query.get("content_hash") ?? "").trim() || record.contentHash,
        serverHash: record.contentHash,
      });
      return json(
        200,
        payloadFor(ctx, record, {
          syncs: await devices.syncedBy(record),
          deviceNames: await syncDeviceNames(devices),
          currentDevice: deviceId,
        }),
      );
    }
    return json(200, payloadFor(ctx, record));
  } catch (caught) {
    if (caught instanceof SaveError) return error(caught.status, caught.message);
    return error(500, caught instanceof Error ? caught.message : String(caught));
  }
}

/** How many versions the client asks its slot to keep: with `autocleanup`, `autocleanup_limit` or RomM's default of 10. */
function slotKeep(ctx: Context): { keep?: number } {
  if (!boolParam(ctx.query.get("autocleanup"))) return {};
  return { keep: intParam(ctx.query.get("autocleanup_limit") ?? undefined) ?? 10 };
}

/** `GET /api/saves/{id}` — one save's metadata. */
export async function save(ctx: Context, id: number): Promise<Response> {
  const store = saveStore(ctx.host, ctx.viewer);
  const record = await store.get(id);
  if (!record) return error(404, `no save with id ${id}`);
  const devices = new DeviceStore(ctx.host.kv, ctx.viewer);
  return json(
    200,
    payloadFor(ctx, record, {
      syncs: await devices.syncedBy(record),
      deviceNames: await syncDeviceNames(devices),
      currentDevice: (ctx.query.get("device_id") ?? "").trim(),
    }),
  );
}

/**
 * `GET /api/saves/{id}/content`: the bytes, as the save's `download_path` names them.
 */
export async function saveContent(ctx: Context, id: number): Promise<Response> {
  const store = saveStore(ctx.host, ctx.viewer);
  const record = await store.get(id);
  if (!record) return error(404, `no save with id ${id}`);
  // **The bytes themselves, served by Ether from its durable storage.** A guest's body is JSON, so a
  // base64 document reached a client as a JSON file written over its save: Grout's `DownloadSave` and
  // Argosy's `downloadSaveContent` both write the body to disk as is, as RomM's `FileResponse` intends.
  // The save's own durable ref (ether#882, ADR-0055): Ether checks it is this plugin's and streams it
  // from disk, so a download costs the plugin nothing whatever the save's size. A ref Ether no longer
  // holds is its 404.
  return {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${record.fileName.replace(/["\\\r\n]/g, "_")}"`,
    },
    body: "",
    blob: { ref: record.blob },
  };
}

/** `DELETE /api/saves/{id}` — remove a save. */
export async function deleteSave(ctx: Context, id: number): Promise<Response> {
  const removed = await saveStore(ctx.host, ctx.viewer).remove(id);
  if (!removed) return error(404, `no save with id ${id}`);
  return json(200, { ok: true });
}

/**
 * `POST /api/saves/delete` — remove several saves: `{"saves": [ids]}` in, the ids removed out.
 *
 * RomM's bulk delete, and the only delete Argosy sends (`deleteSaves`, when a slot is cleared or a
 * state-shaped save is moved). An id that names nothing is skipped rather than failing the batch,
 * because the answer lists what was removed and a client compares against it.
 */
export async function deleteSaves(ctx: Context): Promise<Response> {
  let ids: unknown;
  try {
    ids = (JSON.parse(ctx.body || "{}") as { saves?: unknown })?.saves;
  } catch {
    return error(400, "the request body must be JSON");
  }
  if (!Array.isArray(ids) || !ids.every((id) => Number.isSafeInteger(id))) {
    return error(422, "saves must be a list of save ids");
  }
  const store = saveStore(ctx.host, ctx.viewer);
  const removed: number[] = [];
  for (const id of new Set(ids as number[])) {
    if (await store.remove(id)) removed.push(id);
  }
  return json(200, removed);
}

/** `GET /api/saves/summary` — how many saves a game has, per slot. */
export async function saveSummary(ctx: Context): Promise<Response> {
  const romId = intParam(ctx.query.get("rom_id") ?? undefined);
  if (romId === null) return error(400, "summary needs a rom_id");
  const { total, slots } = await saveStore(ctx.host, ctx.viewer).summary(romId);
  // Grout shows each slot's `latest`: its date and its file.
  return json(200, { total_count: total, slots: slots.map(({ slot, count, latest }) => ({ slot, count, latest: payloadFor(ctx, latest) })) });
}

/** What an upload body can yield, or why it cannot. */
interface Upload {
  romId: number;
  fileName: string;
  content: Keepable;
  emulator?: string;
  slot?: string;
}

/** One part of a `multipart/form-data` body. */
export interface MultipartPart {
  /** The form field name, when the part declared one. */
  name: string;
  /** The uploaded file name, present only on a file part. */
  fileName: string;
  bytes: Uint8Array;
  /** The staged file, on an upload route: the store promotes it and records its MD5. `bytes` is empty. */
  staged?: StagedFile;
}

/** What a store keeps from a part: its staged file, else its bytes. */
export function keepableOf(part: MultipartPart): Keepable {
  return part.staged !== undefined ? { staged: part.staged } : { bytes: part.bytes };
}

/**
 * The boundary a `multipart/form-data` content type declares, or `null` when the type is not
 * multipart or names no boundary. The parameter may be quoted (RFC 2046 §5.1.1).
 */
export function multipartBoundary(contentType: string | undefined): string | null {
  if (contentType === undefined) return null;
  const { type, params } = splitParams(contentType);
  if (type.toLowerCase() !== "multipart/form-data") return null;
  for (const param of params) {
    if (param.name === "boundary" && param.value !== "") return param.value;
  }
  return null;
}

/**
 * Split a `multipart/form-data` body into its parts.
 *
 * **Both RomM clients upload saves this way.** Grout's `UploadSaveWithQuery` and `UpdateSave`
 * write one `saveFile` part with Go's `mime/multipart`; Argosy's `uploadSave*` / `updateSave*` are
 * Retrofit `@Multipart` calls with a `saveFile` part and an optional `screenshotFile`, built by
 * OkHttp. Everything else they send is in the query.
 *
 * The bytes reach the plugin in `bodyBase64` with the client's `contentType` (ether#645).
 *
 * `boundary` comes from the content type when it is known. Without one the boundary is read from
 * the body's first line, which keeps the parser usable on a body whose type was lost; in that mode
 * a body is claimed only when it starts with `--`, so a JSON or raw upload is never mistaken for
 * multipart. Returns `null` for a body that is not multipart, or has no closing structure at all.
 *
 * Works on bytes throughout: a save is arbitrary binary, and decoding the body as text first would
 * replace every invalid UTF-8 sequence and corrupt it.
 */
export function parseMultipart(body: Uint8Array, boundary?: string): MultipartPart[] | null {
  let mark: string;
  if (boundary !== undefined && boundary !== "") {
    mark = boundary;
  } else {
    if (body.length < 5 || body[0] !== 0x2d || body[1] !== 0x2d) return null;
    let end = 2;
    while (end < body.length && body[end] !== 0x0d && body[end] !== 0x0a) end += 1;
    // Transport padding after the boundary is allowed; a boundary never ends in a space.
    mark = latin1(body.subarray(2, end)).replace(/[ \t]+$/, "");
    if (mark === "") return null;
  }
  const dashBoundary = asciiBytes(`--${mark}`);
  // A delimiter is CRLF + `--boundary`; the first may instead open the body (no preamble).
  const delimiter = asciiBytes(`\r\n--${mark}`);

  let at: number;
  if (startsWith(body, dashBoundary, 0)) {
    at = dashBoundary.length;
  } else {
    const first = indexOfBytes(body, delimiter, 0);
    if (first < 0) return null;
    at = first + delimiter.length;
  }

  const parts: MultipartPart[] = [];
  for (;;) {
    // `--boundary--` closes the body.
    if (body[at] === 0x2d && body[at + 1] === 0x2d) break;
    // Skip transport padding, then the CRLF (a bare LF is tolerated) that ends the delimiter line.
    while (body[at] === 0x20 || body[at] === 0x09) at += 1;
    if (body[at] === 0x0d) at += 1;
    if (body[at] !== 0x0a) return parts.length === 0 ? null : parts;
    at += 1;

    const next = indexOfBytes(body, delimiter, at);
    // A body cut off before its closing delimiter is malformed; keeping a part that may be
    // truncated would store a damaged save as if it were whole.
    if (next < 0) return parts.length === 0 ? null : parts;
    parts.push(readPart(body.subarray(at, next)));
    at = next + delimiter.length;
  }
  return parts.length === 0 ? null : parts;
}

/**
 * One part: its headers, then its content exactly — the CRLF before the next delimiter belongs to
 * the delimiter and was never part of the content, so nothing more is trimmed. (An earlier version
 * trimmed a second CRLF, which cut two bytes from every save that ended in `\r\n`.)
 */
function readPart(raw: Uint8Array): MultipartPart {
  let split = indexOfBytes(raw, CRLFCRLF, 0);
  let skip = 4;
  if (split < 0 && raw[0] === 0x0d && raw[1] === 0x0a) {
    // No headers at all: the blank line is the part's first line.
    split = 0;
    skip = 2;
  }
  const headerBytes = split < 0 ? raw : raw.subarray(0, split);
  const content = split < 0 ? new Uint8Array(0) : raw.subarray(split + skip);
  // Header values are UTF-8 from both clients (Go and OkHttp write file names as is).
  const headers = utf8Decode(headerBytes);
  const disposition = /(?:^|\r?\n)content-disposition:[ \t]*([^\r\n]*)/i.exec(headers)?.[1] ?? "";
  let name = "";
  let fileName = "";
  let extended = "";
  for (const param of splitParams(disposition).params) {
    if (param.name === "name") name = param.value;
    else if (param.name === "filename") fileName = param.value;
    else if (param.name === "filename*") extended = decodeExtended(param.value);
  }
  return { name, fileName: extended || fileName, bytes: content.slice() };
}

/**
 * Split `value; a=b; c="d"` into the leading token and its parameters.
 *
 * Quoted strings honour backslash escapes, which is how Go's `mime/multipart` writes a `"` or `\`
 * in a file name (`escapeQuotes`). OkHttp percent-encodes those characters instead and is read
 * back literally, as RomM's own parser would.
 */
function splitParams(header: string): { type: string; params: Array<{ name: string; value: string }> } {
  const out: Array<{ name: string; value: string }> = [];
  let at = header.indexOf(";");
  const head = (at < 0 ? header : header.slice(0, at)).trim();
  while (at >= 0 && at < header.length) {
    at += 1; // past ';'
    const eq = header.indexOf("=", at);
    const semi = header.indexOf(";", at);
    if (eq < 0 || (semi >= 0 && semi < eq)) {
      at = semi;
      continue;
    }
    const name = header.slice(at, eq).trim().toLowerCase();
    let cursor = eq + 1;
    while (header[cursor] === " " || header[cursor] === "\t") cursor += 1;
    let value = "";
    if (header[cursor] === '"') {
      cursor += 1;
      while (cursor < header.length && header[cursor] !== '"') {
        if (header[cursor] === "\\" && cursor + 1 < header.length) cursor += 1;
        value += header[cursor];
        cursor += 1;
      }
      at = header.indexOf(";", cursor);
    } else {
      const end = header.indexOf(";", cursor);
      value = (end < 0 ? header.slice(cursor) : header.slice(cursor, end)).trim();
      at = end;
    }
    out.push({ name, value });
  }
  return { type: head, params: out };
}

/** An RFC 5987 `filename*` value (`UTF-8''name%20here`), or "" when it cannot be read. */
function decodeExtended(value: string): string {
  const match = /^([^']*)'[^']*'(.*)$/.exec(value);
  if (!match || !/^utf-8$/i.test(match[1] ?? "")) return "";
  try {
    return decodeURIComponent(match[2] ?? "");
  } catch {
    return "";
  }
}

const CRLFCRLF = new Uint8Array([0x0d, 0x0a, 0x0d, 0x0a]);

function latin1(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

/** The bytes of an ASCII string; a boundary is ASCII by definition (RFC 2046 `bchars`). */
function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function startsWith(haystack: Uint8Array, needle: Uint8Array, at: number): boolean {
  if (at + needle.length > haystack.length) return false;
  for (let offset = 0; offset < needle.length; offset += 1) {
    if (haystack[at + offset] !== needle[offset]) return false;
  }
  return true;
}

/**
 * Find `needle` in `haystack`. The first byte is located with the typed array's own `indexOf`,
 * which is native in QuickJS, so a 1 MiB save is scanned at native speed and compared in script
 * only where a CR actually occurs.
 */
function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from: number): number {
  const first = needle[0];
  if (first === undefined) return from;
  const last = haystack.length - needle.length;
  let at = Math.max(0, from);
  while (at <= last) {
    at = haystack.indexOf(first, at);
    if (at < 0 || at > last) return -1;
    if (startsWith(haystack, needle, at)) return at;
    at += 1;
  }
  return -1;
}

/** The multipart parts of this request, `null` when it is not multipart, or why it cannot be read. */
export function multipartOf(ctx: Context): MultipartPart[] | null | { detail: string } {
  // A body Ether staged (an upload route) arrives already split, each file with its staged ref.
  if (ctx.uploadParts !== undefined) return ctx.uploadParts;
  const boundary = multipartBoundary(ctx.contentType);
  if (boundary !== null) {
    return parseMultipart(ctx.bodyBytes, boundary) ?? { detail: "the multipart body could not be read" };
  }
  if (/^multipart\//i.test(ctx.contentType ?? "")) return { detail: "the multipart content type names no boundary" };
  // A type that did not survive: sniffed, and claimed only if it starts with a boundary line.
  return parseMultipart(ctx.bodyBytes);
}

/** The save part of a multipart body: the `saveFile` part RomM names, else the first file that is not a screenshot. */
function saveFilePart(parts: MultipartPart[]): MultipartPart | undefined {
  return (
    parts.find((part) => part.name === "saveFile") ??
    parts.find((part) => part.fileName !== "" && part.name !== "screenshotFile")
  );
}

/** A text form field, decoded. */
export function formField(parts: MultipartPart[], name: string): string {
  const found = parts.find((part) => part.name === name && part.fileName === "");
  return found === undefined ? "" : utf8Decode(found.bytes).trim();
}

/**
 * Work out what an upload body is.
 *
 * Three shapes, tried in this order:
 *
 *   1. **Multipart** — what Grout and Argosy send. Ether delivers the exact bytes and the content
 *      type, so the boundary comes from the type. A `screenshotFile` part is accepted and
 *      ignored: RomM files it as the save's thumbnail (not a gallery shot, `romm/screenshots.ts`),
 *      this plugin keeps no thumbnails, and RomM's own answer does not depend on one.
 *   2. **Raw bytes** with `file_name` in the query.
 *   3. **JSON** with base64 `data`.
 *
 * Query parameters are RomM's: `rom_id`, `emulator` and `slot` are query parameters on
 * `POST /api/saves` (`add_save`). A form field of the same name is honoured too, and wins.
 */
function parseUpload(ctx: Context): Upload | { detail: string } {
  const queryRom = intParam(ctx.query.get("rom_id") ?? undefined) ?? intParam(ctx.query.get("romId") ?? undefined);
  // **One name whatever the body's shape** (`storedName`): a path left in it passed the overwrite check and then
  // replaced the save of its last part.
  const queryName = storedName(ctx.query.get("file_name") ?? ctx.query.get("filename") ?? "") ?? "";

  const multipart = multipartOf(ctx);
  if (multipart !== null && "detail" in multipart) return multipart;
  if (multipart !== null) {
    const file = saveFilePart(multipart);
    if (file === undefined || partSize(file) === 0) {
      return { detail: "the multipart upload carried no saveFile part" };
    }
    const romId = intParam(formField(multipart, "rom_id")) ?? queryRom;
    if (romId === null) return { detail: "a multipart upload needs rom_id" };
    const fileName = storedName(file.fileName) ?? queryName;
    // RomM: "Save file has no filename" (400).
    if (fileName === "") return { detail: "Save file has no filename" };
    // Reading only the form once filed every Grout upload under the default slot with no emulator,
    // so negotiation (which pairs on slot) never found it again.
    const emulator = formField(multipart, "emulator") || (ctx.query.get("emulator") ?? "").trim();
    const slot = formField(multipart, "slot") || (ctx.query.get("slot") ?? "").trim();
    return {
      romId,
      fileName,
      content: keepableOf(file),
      ...(emulator === "" ? {} : { emulator }),
      ...(slot === "" ? {} : { slot }),
    };
  }

  // Explicit raw upload: the name came in the query, so there is no envelope to read.
  if (queryName) {
    if (queryRom === null) return { detail: "a raw upload needs rom_id" };
    const content: Keepable = ctx.bodyStaged !== undefined ? { staged: ctx.bodyStaged } : { bytes: ctx.bodyBytes };
    if ((content.staged?.size ?? content.bytes?.length ?? 0) === 0) return { detail: "the upload is empty" };
    return {
      romId: queryRom,
      fileName: queryName,
      content,
      ...(ctx.query.get("emulator") === null ? {} : { emulator: ctx.query.get("emulator")! }),
      ...(ctx.query.get("slot") === null ? {} : { slot: ctx.query.get("slot")! }),
    };
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(ctx.body || "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { detail: "a save needs rom_id, file_name and base64 data" };
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return { detail: "the request body must be multipart, JSON, or a raw upload with file_name in the query" };
  }

  const romId = numberOf(body.rom_id) ?? numberOf(body.romId) ?? queryRom;
  if (romId === null) return { detail: "a save needs rom_id" };

  const fileName = storedName(String(body.file_name ?? body.filename ?? body.name ?? ""));
  if (fileName === null) return { detail: "a save needs file_name" };

  const encoded = body.data ?? body.content ?? body.bodyBase64;
  if (typeof encoded !== "string" || encoded === "") return { detail: "a save needs base64 data" };
  const bytes = base64Decode(encoded);
  if (bytes.length === 0) return { detail: "the base64 data decoded to nothing" };

  return {
    romId,
    fileName,
    content: { bytes },
    ...(typeof body.emulator === "string" ? { emulator: body.emulator } : {}),
    ...(typeof body.slot === "string" || typeof body.slot === "number" ? { slot: String(body.slot) } : {}),
  };
}

/**
 * The bytes a `PUT /api/saves/{id}` carries, `null` when it carries none (RomM's `saveFile` is
 * optional there: a screenshot-only update still marks the device synced), or why it cannot be read.
 */
function parseUpdate(ctx: Context): Keepable | null | { detail: string } {
  const multipart = multipartOf(ctx);
  if (multipart !== null && "detail" in multipart) return multipart;
  if (multipart !== null) {
    const file = saveFilePart(multipart);
    return file === undefined || partSize(file) === 0 ? null : keepableOf(file);
  }
  if (ctx.body === "" || ctx.body === "{}") return null;
  try {
    const parsed = JSON.parse(ctx.body || "{}") as Record<string, unknown> | null;
    const encoded = parsed?.data ?? parsed?.content;
    if (typeof encoded !== "string" || encoded === "") return null;
    const bytes = base64Decode(encoded);
    return bytes.length === 0 ? null : { bytes };
  } catch {
    return { detail: "the request body must be multipart or JSON" };
  }
}

/**
 * RomM's `overwrite` rule for an upload from a device (`add_save`, RomM 5.4.1): refuse with 409
 * when the server copy moved on since this device last synced, unless the client says
 * `overwrite=true`. Both clients act on the 409 — Grout reconciles it as a download or a conflict
 * (`saves/flow.go`), Argosy reports a conflict (`SaveUploader`) — so answering 200 would silently
 * overwrite another device's progress.
 *
 *   * With a `slot`: the slot's newest save (any file name) must be one this device has synced
 *     at its current version. A slot this device never synced, but that has saves, is a conflict.
 *   * Without one: only a same-name save is checked, and only when this device has a sync mark
 *     for it that is older than the save.
 *
 * RomM 5.4.1 compares its timestamps; so does this, through the sync marks the upload,
 * `/downloaded` and `/sync/complete` write (`DeviceStore.markSynced`, `syncedAt` = the save's
 * `updated_at`).
 */
async function overwriteConflict(
  store: SaveStore,
  devices: DeviceStore,
  deviceId: string,
  upload: Upload,
): Promise<string | null> {
  const slot = (upload.slot ?? "").trim();
  const records = await store.list(upload.romId);
  if (slot !== "") {
    const latest = records
      .filter((record) => record.slot === slot)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    if (latest === undefined) return null;
    const mark = await devices.mark(latest, deviceId);
    if (mark === null || Date.parse(mark.lastSynced) < Date.parse(latest.updatedAt)) {
      return "Slot has a newer save since your last sync";
    }
    return null;
  }
  const existing = records.find((record) => record.fileName === upload.fileName && record.slot === DEFAULT_SLOT);
  if (existing === undefined) return null;
  const mark = await devices.mark(existing, deviceId);
  if (mark !== null && Date.parse(mark.lastSynced) < Date.parse(existing.updatedAt)) {
    return "Save has been updated since your last sync";
  }
  return null;
}

/** FastAPI's reading of a boolean query value. */
function boolParam(raw: string | null): boolean {
  return /^(1|true|t|yes|y|on)$/i.test((raw ?? "").trim());
}

/**
 * `PUT /api/saves/{id}` — replace a save's bytes in place (Grout `UpdateSave`, Argosy
 * `updateSave` / `updateSaveWithDevice`).
 *
 * RomM's `update_save` keeps the save's name, slot and emulator and writes the new bytes under
 * them, whatever the part's own file name says; it has no `overwrite` check, and neither has this.
 * A `slot` query (Argosy sends one) is ignored there too. With a `device_id`, the device is marked
 * synced to the result, with its `content_hash` as baseline only when bytes came with it.
 */
export async function updateSave(ctx: Context, id: number): Promise<Response> {
  const store = saveStore(ctx.host, ctx.viewer);
  const record = await store.get(id);
  if (!record) return error(404, `Save with ID ${id} not found`);
  const deviceId = (ctx.query.get("device_id") ?? "").trim();
  const devices = new DeviceStore(ctx.host.kv, ctx.viewer);
  if (deviceId && !(await devices.active(deviceId))) return error(404, `Device with ID ${deviceId} not found`);

  const update = parseUpdate(ctx);
  if (update !== null && "detail" in update) return error(400, update.detail);
  let updated = record;
  try {
    if (update !== null) {
      const replaced = await store.replace(id, { ...update, ...(deviceId === "" ? {} : { deviceId }) });
      // Deleted since it was read above: answering the old record said the new bytes were kept.
      if (replaced === null) return error(404, `Save with ID ${id} not found`);
      updated = replaced;
    }
  } catch (caught) {
    if (caught instanceof SaveError) return error(caught.status, caught.message);
    throw caught;
  }
  if (!deviceId) return json(200, payloadFor(ctx, updated));
  const clientHash = update === null ? "" : (ctx.query.get("content_hash") ?? "").trim() || updated.contentHash;
  await devices.markBeside(updated.id, deviceId, {
    syncedAt: updated.updatedAt,
    ...(clientHash ? { clientHash } : {}),
    serverHash: updated.contentHash,
  });
  return json(
    200,
    payloadFor(ctx, updated, {
      syncs: await devices.syncedBy(updated),
      deviceNames: await syncDeviceNames(devices),
      currentDevice: deviceId,
    }),
  );
}

/** Why a device id is refused: Ether's store cannot hold a key with it (`DeviceStore.fits`). */
const ID_TOO_LONG = "The device id is too long.";

/** `GET /api/devices` — the paired devices a client compares its own id against. */
export async function devices(ctx: Context): Promise<Response> {
  return json(200, (await new DeviceStore(ctx.host.kv, ctx.viewer).list()).map(devicePayload));
}

/**
 * `POST /api/devices` — register or update a device.
 *
 * A client that names its id, or whose MAC address or host name this viewer's devices already have, is
 * that device; any other is a new one (`DeviceStore.register`).
 * The response carries `device_id` as well as `id`; Grout decodes only the former, so
 * a response with just `id` registers cleanly and hands back an empty device.
 */
export async function registerDevice(ctx: Context): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(ctx.body || "{}") as unknown;
    body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return error(400, "the request body must be JSON");
  }
  // **The owner is the signed-in viewer**, never the body's: `register` writes the store's viewer.
  const store = new DeviceStore(ctx.host.kv, ctx.viewer);
  if (!store.fits(text(body.id) || text(body.device_id))) return error(422, ID_TOO_LONG);
  return json(200, registrationPayload(await store.register(body)));
}

/**
 * `PUT /api/devices/{id}` — a client updating its own device row.
 *
 * **This route answered 405**, and a 405 is the worst answer for a client that sends it on
 * every heartbeat: `docs/client-landscape.md` records Argosy hitting exactly that, and its
 * install routes then fell through to a 404, so pairing appeared to half-work.
 *
 * It is an update, not a second registration path: the path id is forced onto the body, so a
 * client cannot PUT one device and have another created. `register` already matches an explicit
 * id, so the row is updated in place and keeps its `createdAt`.
 */
export async function updateDevice(ctx: Context, id: string): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(ctx.body || "{}") as unknown;
    body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return error(400, "the request body must be JSON");
  }
  const store = new DeviceStore(ctx.host.kv, ctx.viewer);
  // **An unknown id is restored, not refused.** Devices live in plugin KV, which a reset or an
  // eviction can empty; Argosy then PUTs its id on every launch and never registers again, so a 404
  // here left its save sync (`sync/negotiate`, also keyed by the device) failing until the owner
  // re-paired it. Measured live after a reset. The path id is kept, so the client's id stays valid.
  // **The body is merged over the stored device**, never taken whole: Argosy's PUT carries only
  // `{"capabilities": …}`, and rebuilding the row from that blanked the device's name and platform.
  // **Another viewer's device is not there**: an id this viewer does not hold is restored as theirs,
  // whoever else holds it, so the answer never says whether someone does (`DeviceStore`).
  if (!store.fits(id)) return error(422, ID_TOO_LONG);
  const existing = await store.get(id);
  const stored: Record<string, unknown> = existing
    ? {
        name: existing.name,
        platform: existing.platform,
        client: existing.client,
        client_version: existing.clientVersion,
        ip_address: existing.ipAddress,
        mac_address: existing.macAddress,
        hostname: existing.hostname,
        sync_mode: existing.syncMode,
      }
    : {};
  // The path wins over the body: an update must not be able to name a different device.
  const updated = await store.register({ ...stored, ...body, id });
  return json(200, devicePayload(updated));
}

/** `GET /api/devices/{id}` — one device, spelled `id` as RomM does here. */
export async function device(ctx: Context, id: string): Promise<Response> {
  const found = await new DeviceStore(ctx.host.kv, ctx.viewer).get(id);
  if (!found) return error(404, `Device with ID ${id} not found`);
  return json(200, devicePayload(found));
}

/** `DELETE /api/devices/{id}` */
export async function deleteDevice(ctx: Context, id: string): Promise<Response> {
  const removed = await new DeviceStore(ctx.host.kv, ctx.viewer).remove(id);
  if (!removed) return error(404, `Device with ID ${id} not found`);
  return json(200, { ok: true });
}

/**
 * `POST /api/saves/{id}/downloaded` — a device says it has this save.
 *
 * This is what makes `device_syncs` real. A missing device is a 400 rather than a
 * silent success: a mark against no device is a row nobody can act on.
 */
export async function markDownloaded(ctx: Context, id: number): Promise<Response> {
  const store = saveStore(ctx.host, ctx.viewer);

  const record = await store.get(id);
  if (!record) return error(404, `no save with id ${id}`);

  let deviceId = (ctx.query.get("device_id") ?? "").trim();
  let clientHash = (ctx.query.get("content_hash") ?? "").trim();
  if (ctx.body) {
    try {
      const body = JSON.parse(ctx.body) as { device_id?: unknown; content_hash?: unknown };
      if (!deviceId && typeof body.device_id === "string") deviceId = body.device_id.trim();
      if (!clientHash && typeof body.content_hash === "string") clientHash = body.content_hash.trim();
    } catch {
      // fall through to the error below
    }
  }
  if (!deviceId) return error(400, "marking a save downloaded needs a device_id");

  const devices = new DeviceStore(ctx.host.kv, ctx.viewer);
  if (!(await devices.active(deviceId))) return error(400, `no device with id ${deviceId}`);
  // RomM's `confirm_download`: the device now holds the save's current version. A hash is a
  // baseline only when it equals the server's — any other value, or none (Grout sends none),
  // proves nothing about what the device holds, so both are left unknown rather than recorded
  // wrong. Negotiation still answers `no_op` for the downloaded copy, because its MD5 equals the
  // server's.
  const agreed = clientHash.toLowerCase() === record.contentHash;
  await devices.markSynced(id, deviceId, {
    syncedAt: record.updatedAt,
    ...(agreed ? { clientHash: record.contentHash, serverHash: record.contentHash } : {}),
  });
  // RomM answers the save, as `GET /api/saves/{id}` would for this device. Argosy decodes it as one
  // and fails the confirmation on anything else, so the device offers the same save again.
  return json(
    200,
    payloadFor(ctx, record, { syncs: await devices.syncedBy(record), deviceNames: await syncDeviceNames(devices), currentDevice: deviceId }),
  );
}

function intParam(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") return null;
  if (!/^\d+$/.test(raw.trim())) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function numberOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number.parseInt(value, 10);
  return null;
}

export type { SaveRecord };
