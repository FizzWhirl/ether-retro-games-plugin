// BIOS files, in RomM's own vocabulary rather than an invented one.
//
// The BIOS problem looked like it needed a mapping
// table: the retrobios pack organises files as `bios/<Manufacturer>/<Platform>/…`, and a
// loose name match against our slugs reached 77 of 92 while mis-assigning PlayStation 2, 3
// and Vita all to `psx`. Building that table would have been guessing at a mapping someone
// else had already published.
//
// RomM publishes it. `backend/models/fixtures/known_bios_files.json` keys every entry on
// **`<platform_fs_slug>:<filename>`** — the platform is named in the key, in exactly the
// slug vocabulary this adapter serves. At tag 5.5.2 that is 377 entries over 53 slugs, of
// which **42 are slugs we serve**. Nothing to map, nothing to guess.
//
// A file is identified by its **hash**, not its name, and content is served only after it matches
// (`bios-file.ts`). **A BIOS that is wrong does not fail safely** — it bricks a save or a boot — so a
// near match is worse than nothing. The plugin reads none of the operator's own files.

import { utf8Encode } from "./bytes.ts";
import { splitExtension } from "./names.ts";

export class FirmwareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FirmwareError";
  }
}

/**
 * RomM slugs we serve under a different name.
 *
 * A slug we serve under another name is filed under ours, so its BIOS appears for the
 * platform the operator actually browses. The mapping can make two RomM slugs land on one of
 * ours with the same filename — `msx` and `msx2` both list one shared file — and the later
 * entry wins. That merge is required rather than convenient: `stableId` is derived from slug
 * and name, so keeping both would publish one id twice.
 */
export const BIOS_CANONICAL: Readonly<Record<string, string>> = {
  atari8bit: "atari800",
  msx2: "msx",
  "odyssey-2-slash-videopac-g7000": "odyssey",
  "super-gb": "sgb",
};

/** One manifest entry: whatever hashes RomM publishes for a file. */
export interface BiosEntry {
  size: string;
  crc: string;
  md5: string;
  sha1: string;
}

/** `slug:filename` to its hashes. */
export type Manifest = Map<string, BiosEntry>;

/** Split a manifest key into its slug and file name, or null when it has no platform. */
export function splitKey(key: string): { slug: string; name: string } | null {
  const colon = key.indexOf(":");
  if (colon <= 0) return null;
  const slug = key.slice(0, colon).trim();
  const name = key.slice(colon + 1).trim();
  if (slug === "" || name === "") return null;
  return { slug, name };
}

/**
 * Read RomM's fixture into `slug:filename -> hashes`.
 *
 * The shipped shape is an object whose keys carry the platform and whose values carry the
 * hashes:
 *
 *     "3do:3do_arcade_saot.bin": {"size": "524288", "crc": "b832da9a", ...}
 *
 * A key without a colon is skipped rather than guessed at: without the platform there is no
 * way to answer "what does this platform need", and filing it under a default would put one
 * platform's BIOS on another's list.
 */
export function parseManifest(text: string): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new FirmwareError(`manifest is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new FirmwareError(`manifest should be an object, got ${Array.isArray(raw) ? "array" : typeof raw}`);
  }

  const out: Manifest = new Map();
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const parts = splitKey(key);
    if (parts === null || typeof value !== "object" || value === null) continue;
    const entry = value as Record<string, unknown>;
    const slug = BIOS_CANONICAL[parts.slug] ?? parts.slug;
    const hashes: BiosEntry = { size: "", crc: "", md5: "", sha1: "" };
    for (const field of ["size", "crc", "md5", "sha1"] as const) {
      const raw = entry[field];
      if (raw !== undefined && raw !== null && raw !== "") hashes[field] = String(raw).trim();
    }
    // Last wins on a canonicalised collision, matching the Python module.
    out.set(`${slug}:${parts.name}`, hashes);
  }

  if (out.size === 0) throw new FirmwareError("manifest contained no <platform>:<file> entries");
  return out;
}

/**
 * A positive 31-bit id that survives a manifest refresh.
 *
 * Derived from the platform and the filename for the same reason catalogue ids are: a client
 * that remembered a BIOS by id should not be orphaned when the manifest is regenerated.
 */
export function stableId(platformSlug: string, fileName: string): number {
  return crc32Of(`${platformSlug}\u0000${fileName}`) & 0x7fffffff;
}

/** CRC32 of a string, as an unsigned 32-bit number. */
function crc32Of(text: string): number {
  // The same polynomial `sources/crc32.ts` uses, over bytes rather than a typed array. Kept
  // local so this module has no dependency on the byte hasher's input shape.
  let crc = 0xffffffff;
  const bytes = utf8Encode(text);
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * One firmware row in the shape RomM's `Firmware` model decodes.
 *
 * **The keys are snake_case because they are the wire format, not an internal struct.** Grout
 * carries JSON tags (`platform_id`, `file_path`, `file_size_bytes`, `missing_from_fs`), so a
 * camelCase payload decodes to a struct of zero values — a firmware list where every row is
 * blank, which is exactly the failure `fs_size_bytes` caused for ROMs and the reason this
 * interface is spelled out key by key. Diffed against Python's `entry_payload`, which is the
 * implementation that has been exercised against a client.
 */
export interface FirmwarePayload {
  id: number;
  /** Filled by the route, which owns the integer ids a client already holds. */
  platform_id: number;
  file_name: string;
  file_name_no_tags: string;
  file_name_no_ext: string;
  file_extension: string;
  file_path: string;
  file_size_bytes: number;
  full_path: string;
  missing_from_fs: boolean;
  is_verified: boolean;
  crc_hash: string;
  md5_hash: string;
  sha1_hash: string;
  created_at: string;
  updated_at: string;
}

export class FirmwareStore {
  private readonly byPlatform = new Map<string, Array<{ name: string; entry: BiosEntry }>>();

  constructor(manifest: Manifest) {
    for (const [key, entry] of manifest) {
      const parts = splitKey(key);
      if (parts === null) continue;
      const rows = this.byPlatform.get(parts.slug) ?? [];
      rows.push({ name: parts.name, entry });
      this.byPlatform.set(parts.slug, rows);
    }
    for (const rows of this.byPlatform.values()) {
      rows.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    }
  }

  platforms(): string[] {
    return [...this.byPlatform.keys()].sort();
  }

  forPlatform(platformSlug: string): Array<{ name: string; entry: BiosEntry }> {
    return this.byPlatform.get(platformSlug) ?? [];
  }

  /**
   * One firmware row, as RomM's model expects it.
   *
   * `filePath` is `bios/<slug>/<name>` because RomM stores firmware under the platform's
   * folder in the library's `bios` directory, and the client matches on the basename of this
   * path as well as on the name — so the path has to be the real convention, not a label. The row says
   * the file is missing; `romm/firmware.ts` marks the ones that can be fetched as present.
   */
  payload(platformSlug: string, fileName: string, entry: BiosEntry): FirmwarePayload {
    const { stem, extension } = splitExtension(fileName);
    return {
      id: stableId(platformSlug, fileName),
      platform_id: 0,
      file_name: fileName,
      file_name_no_tags: stem,
      file_name_no_ext: stem,
      file_extension: extension,
      file_path: `bios/${platformSlug}/${fileName}`,
      file_size_bytes: /^\d+$/.test(entry.size) ? Number.parseInt(entry.size, 10) : 0,
      full_path: "",
      missing_from_fs: true,
      // About the manifest's entry: whether it carries a hash to check a file against.
      is_verified: entry.sha1 !== "" || entry.md5 !== "",
      crc_hash: entry.crc,
      md5_hash: entry.md5,
      sha1_hash: entry.sha1,
      created_at: "1970-01-01T00:00:00Z",
      updated_at: "1970-01-01T00:00:00Z",
    };
  }

  /** (platformSlug, file name, entry) for an id, or null. */
  identify(firmwareId: number): { slug: string; name: string; entry: BiosEntry } | null {
    for (const [slug, rows] of this.byPlatform) {
      for (const row of rows) {
        if (stableId(slug, row.name) === firmwareId) return { slug, name: row.name, entry: row.entry };
      }
    }
    return null;
  }
}
