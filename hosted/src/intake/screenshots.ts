// Gallery screenshots a client uploads: their bytes in Ether's durable namespace, their records in KV.
//
// RomM 5 keeps a per-user screenshot gallery (`POST /api/screenshots`, `endpoints/screenshots.py`), and
// Argosy's "Upload Screenshots" sync setting sends every screenshot taken during play to it. A
// screenshot is user data, so its bytes are durable like a save's and a state's (`intake/durable.ts`,
// ADR-0051): the library cache would evict exactly the shot nobody has opened since a device cached it.
// An upload arrives staged on a declared upload route, so a full-screen PNG of several megabytes never
// enters the plugin.
//
// **Screenshots may not crowd saves out**: they share Ether's durable quota with saves and states and stop at
// {@link SCREENSHOT_BUDGET_BYTES} of its default 1 GiB, or the same share of what the owner set (ADR-0114). What a refusal costs is small: Argosy uploads a copy of a
// file that stays in the emulator's screenshot folder, and a 507 leaves its upload queued for later.
//
// **Each viewer's own** (ADR-0085): RomM's gallery is per user, so a screenshot is filed under the
// viewer whose request uploaded it, and another viewer's id answers not-found. Ids are one namespace
// across viewers, and the budget and count below are the plugin's, summed over every viewer.
//
// Layout: one key per screenshot, `shot:v4:<viewer>:<game id>:<id>`, naming its durable ref (ADR-0118). A
// rom's detail lists its screenshots on every request: one listing of the keys, then a read of that
// game's, and most games have none.

import type { Host, KvService } from "../host.ts";
import { describe, shareNow, type Keepable, type Share } from "./durable.ts";
import { BytesRefused, RecordsFull, type KeptBytes, type Naming } from "./kept-bytes.ts";
import { everyones, GameRecords, type Filed } from "./game-records.ts";
import { isQuotaError } from "./record-keys.ts";
import { contentHash, storedName } from "./saves.ts";
import type { Viewer } from "./viewer.ts";
import { splitExtension } from "../sources/names.ts";

/** One screenshot's metadata, as its key's value: the key says whose it is, its game and its id. */
interface StoredScreenshot {
  /** The rom's platform when it was uploaded, for RomM's `file_path`. */
  platformSlug: string;
  fileName: string;
  size: number;
  /** RomM's flag for a screenshot other users may see; an upload starts private, as RomM's does. */
  isPublic: boolean;
  createdAt: string;
  updatedAt: string;
  /** The image: a durable ref, `durable:<sha256>`. */
  blob: string;
}

export type ScreenshotRecord = StoredScreenshot & Filed;

/**
 * The largest screenshot accepted, as `uploadPaths` declares the route: far over any screen's PNG. A
 * larger one is a 413, which Argosy records as rejected rather than retrying.
 */
export const MAX_SCREENSHOT_BYTES = 32 * 1024 * 1024;

/** How many bytes of screenshots the plugin keeps at Ether's default quota, every viewer's together (ADR-0056). */
export const SCREENSHOT_BUDGET_BYTES = 128 * 1024 * 1024;

/** How many screenshots the plugin keeps at the default quota, every viewer's together: each is a durable file. */
export const MAX_SCREENSHOTS = 500;

const SCREENSHOT_SHARE: Share = { bytes: SCREENSHOT_BUDGET_BYTES, count: MAX_SCREENSHOTS, ofFiles: 0.15, most: 1000 };

/** RomM's `ALLOWED_IMAGE_EXTENSIONS` (`utils/media_types.py`, 5.4.1). */
export const SCREENSHOT_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "tiff", "tif", "bmp", "avif"];

/**
 * The types RomM serves inline (`IMAGE_EXT_BY_MIME_TYPE`, `build_asset_file_response`); every
 * other allowed image is an `application/octet-stream` attachment there, and here.
 */
const INLINE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/** The user every screenshot is filed under, and the name `/api/users/me` reports for it. */
export const SCREENSHOT_USERNAME = "ether";

const PREFIX = "shot:v4:";

export class ScreenshotError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ScreenshotError";
    this.status = status;
  }
}

/** The content type and disposition RomM answers a screenshot's bytes with. */
export function screenshotContentType(fileName: string): { type: string; inline: boolean } {
  const type = INLINE_TYPES[splitExtension(fileName).extension.toLowerCase()];
  return type === undefined ? { type: "application/octet-stream", inline: false } : { type, inline: true };
}

/**
 * RomM's `ScreenshotSchema` (`endpoints/responses/assets.py`, 5.4.1): every field, so a client that
 * decodes it strictly finds each key. Argosy's `RomMUserScreenshot` needs `id` and `rom_id`.
 */
export function screenshotPayload(record: ScreenshotRecord, userId: number): Record<string, unknown> {
  const { stem, extension } = splitExtension(record.fileName);
  const filePath = `users/${SCREENSHOT_USERNAME}/screenshots/${record.platformSlug}/${record.romId}`;
  return {
    id: record.id,
    rom_id: record.romId,
    user_id: userId,
    file_name: record.fileName,
    file_name_no_tags: stem,
    file_name_no_ext: stem,
    file_extension: extension,
    file_path: filePath,
    file_size_bytes: record.size,
    full_path: `${filePath}/${record.fileName}`,
    // RomM's `download_path`: the content route, with the version and name joined so a cache keyed on
    // the URL sees a replacement. The route ignores both.
    download_path:
      `/api/screenshots/${record.id}/content` +
      `?timestamp=${encodeURIComponent(record.updatedAt)}&name=${encodeURIComponent(record.fileName)}`,
    missing_from_fs: false,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    // An upload is a gallery shot by definition (`add_screenshot` sets it); the save and state
    // thumbnails RomM also keeps in this table are not stored here.
    is_gallery: true,
    is_public: record.isPublic,
  };
}

/** RomM's `UserScreenshotSchema`: the screenshot with its owner, for `all_user_screenshots`. */
export function userScreenshotPayload(record: ScreenshotRecord, userId: number): Record<string, unknown> {
  return { ...screenshotPayload(record, userId), username: SCREENSHOT_USERNAME, user_avatar_path: "", user_updated_at: null };
}

/**
 * The screenshot keys of a rom's detail, as RomM's `DetailedRomSchema` reports them for the viewer:
 * `user_screenshots` (theirs, newest first) and `all_user_screenshots` (the gallery they can see —
 * theirs: another user's shows only once made public, which no route here does).
 */
export async function romScreenshotFields(store: ScreenshotStore | null, viewer: Viewer | null, romId: number): Promise<Record<string, unknown>> {
  const mine = store === null ? [] : await store.list(romId);
  const userId = viewer?.userId ?? 0;
  return {
    user_screenshots: mine.map((record) => screenshotPayload(record, userId)),
    all_user_screenshots: mine.map((record) => userScreenshotPayload(record, userId)),
  };
}

/**
 * One viewer's screenshots: records in KV, bytes durable.
 *
 * A write stores the bytes first and the record second, so a crash between them leaves a noted blob
 * rather than an id with no bytes (`intake/kept-bytes.ts`).
 */
export class ScreenshotStore {
  private readonly host: Host;
  private readonly shots: GameRecords<StoredScreenshot>;
  private readonly kept: KeptBytes;

  constructor(host: Host, viewer: Viewer, kept: KeptBytes) {
    this.host = host;
    this.shots = new GameRecords(host.kv, PREFIX, viewer, storedScreenshot);
    this.kept = kept;
  }

  async get(id: number): Promise<ScreenshotRecord | null> {
    return (await this.shots.get(id))?.record ?? null;
  }

  /** A rom's screenshots, newest first (RomM sorts `user_screenshots` by `created_at`). */
  async list(romId: number): Promise<ScreenshotRecord[]> {
    return (await this.shots.list([romId]))
      .map(({ record }) => record)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  }

  /**
   * Store or replace a screenshot.
   *
   * Replacement is by `(romId, fileName)`, as RomM's `add_screenshot` updates the row it finds for
   * that name, rom and user; the id, `createdAt` and visibility are kept.
   */
  async put(input: Keepable & {
    romId: number;
    platformSlug: string;
    fileName: string;
    now?: () => Date;
  }): Promise<ScreenshotRecord> {
    const fileName = storedName(input.fileName);
    if (fileName === null) throw new ScreenshotError("Screenshot file has no filename");
    if (!SCREENSHOT_EXTENSIONS.includes(splitExtension(fileName).extension.toLowerCase())) {
      throw new ScreenshotError(
        `Unsupported image file type. Allowed: ${SCREENSHOT_EXTENSIONS.map((ext) => `.${ext}`).sort().join(", ")}`,
      );
    }
    const content = describe(input, contentHash);
    if (content === null || content.size === 0) throw new ScreenshotError("a screenshot must contain bytes");
    if (content.size > MAX_SCREENSHOT_BYTES) {
      throw new ScreenshotError(
        `Screenshot file exceeds the maximum allowed size of ${MAX_SCREENSHOT_BYTES} bytes (this one is ${content.size})`,
        413,
      );
    }

    const held = (await this.shots.list([input.romId])).find(({ record }) => record.fileName === fileName);
    const existing = held?.record;
    const limit = await shareNow(this.host, SCREENSHOT_SHARE);
    const place = held === undefined ? await this.shots.place(input.romId) : null;
    if (place !== null && place.everyones >= limit.count) {
      // The limits are everyone's (ADR-0085): a figure here would tell one viewer what the others keep.
      throw new ScreenshotError("the plugin's shared limit on screenshots is reached. Delete a screenshot to make room.", 507);
    }
    const more = content.size - (existing?.size ?? 0);
    // Every record is read only when what is held of all kinds leaves the screenshots' share in doubt.
    if (limit.held + more > limit.bytes && (await this.everyonesBytes()) + more > limit.bytes) {
      throw new ScreenshotError("the plugin's shared screenshot space is full. Delete a screenshot to make room.", 507);
    }
    const at = (input.now?.() ?? new Date()).toISOString();
    const stored = (blob: string): StoredScreenshot => ({
      platformSlug: input.platformSlug,
      fileName,
      size: content.size,
      isPublic: existing?.isPublic ?? false,
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
      blob,
    });
    const { key, id } = held !== undefined ? { key: held.key, id: held.record.id } : place!;
    try {
      const [blob] = await this.kept.write({
        key,
        files: [{ name: fileName, from: content.from }],
        record: ([ref]) => JSON.stringify(stored(ref!)),
        ...(existing === undefined ? {} : { was: [existing.blob] }),
      });
      return { ...stored(blob!), id, romId: input.romId };
    } catch (caught) {
      if (caught instanceof RecordsFull) throw new ScreenshotError("the plugin's storage has no room for another record. Delete a screenshot or a state to make room.", 507);
      if (!(caught instanceof BytesRefused)) throw caught;
      // Ether's reason names what everyone keeps: it goes to the plugin log for the owner (ADR-0085).
      console.log(`[screenshots] Ether's durable storage refused one: ${caught.message.slice(0, 160)}`);
      if (isQuotaError(caught)) throw new ScreenshotError("the plugin's shared storage is full. Delete a screenshot or a state to make room.", 507);
      throw new ScreenshotError("Ether's durable storage refused the screenshot", 503);
    }
  }

  async remove(id: number): Promise<boolean> {
    const gone = await this.shots.get(id);
    if (gone === null) return false;
    await this.kept.drop([gone.record.blob], async () => await this.shots.remove(gone.key));
    return true;
  }

  private async everyonesBytes(): Promise<number> {
    return (await everyones(this.host.kv, PREFIX, storedScreenshot)).reduce((sum, { stored: shot }) => sum + shot.size, 0);
  }
}

/** Every viewer's screenshots, each with the durable ref it names. */
export async function screenshotBlobs(kv: KvService): Promise<Naming[]> {
  return (await everyones(kv, PREFIX, storedScreenshot)).map(({ key, stored }) => ({ key, refs: [stored.blob] }));
}

function storedScreenshot(value: Partial<StoredScreenshot>): StoredScreenshot | null {
  return typeof value.fileName === "string" &&
    typeof value.size === "number" &&
    typeof value.createdAt === "string" &&
    typeof value.updatedAt === "string" &&
    typeof value.platformSlug === "string" &&
    typeof value.isPublic === "boolean" &&
    typeof value.blob === "string"
    ? (value as StoredScreenshot)
    : null;
}
