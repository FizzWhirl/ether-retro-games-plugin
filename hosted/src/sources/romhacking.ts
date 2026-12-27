// Romhacking.net's hacks and translations, each listed as a game of its own and made at play by
// patching its base ROM, as RetroAchievements' are (ADR-0105, after ADR-0101).
//
// **Where they come from.** archive.org keeps Romhacking.net as it closed, a frozen item
// (`romhacking.net-20240801`, behind an archive.org login): its database as SQL and every patch in one
// 12.6 GB ZIP. Each hack's or translation's row names its patch archive and, as free text, the ROM it
// was made for (`rominfo`: a No-Intro name and the file's and the ROM's SHA-1 and CRC-32). A scan
// (`scripts/romhacking-scan.ts`, kept as the `romhacking-scan` release) ties each row to a file of the
// built catalogue (a game's of any kind) by that checksum, reads only its patch archive out of the big ZIP by range,
// applies the patch to the catalogue's base and keeps the result's CRC-32, SHA-1, MD5 and size. **Only
// a result the scan made is listed**: IPS names neither base nor result, so the scan's hash of what it
// made is the only checksum there is.
//
// **What the build lists.** Each scan result whose base is a file of the platform is a game of
// the hack or translation kind (behind the owner's switches, ADR-0076), its one file the scan's
// checksums and its base's extension. Beside the platform's index the build publishes
// `<slug>.romhacking.json`: how to make each (`RhdnRecipe`).
//
// **At play** (`intake/patched.ts`): the base is fetched as any game's file; the patch archive is read
// by range from the big ZIP where the scan found it (the install's archive.org account signs the
// request), the host opens it and the patch is taken out; the base is given the header or byte order
// the patch was made for, patched, put back in the catalogue's form, and kept only when its CRC-32 and
// size are the scan's.

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "./blob.ts";
import { utf8Decode } from "./bytes.ts";
import type { DatRecord } from "./dat.ts";
import { EVERY_KIND, type ReleaseKind } from "./release-kinds.ts";
import { prebuiltFile, prebuiltIndex } from "./prebuilt.ts";
import { PATCH_FORMATS, type PatchFormat } from "./patch.ts";
import { languageNamed, languagesIn, parentheticals } from "./titles.ts";
import type { KnownEntry } from "./ranged-zip.ts";
import type { StoredGame } from "./store.ts";
import { extensionSuffix } from "./names.ts";

/** archive.org's item of Romhacking.net as it closed, and its two files the scan reads. */
export const RHDN_ITEM = "romhacking.net-20240801";
export const RHDN_ZIP = "rhdn_20240801.zip";
export const RHDN_SQL_ZIP = "romhacking.sql.zip";

/** A file of the item, as archive.org serves it. */
export function rhdnUrl(file: string): string {
  return `https://archive.org/download/${RHDN_ITEM}/${file}`;
}

/** Whether a name is one the scan gave a Romhacking.net result: it carries its entry's number (`… (RHDN 609).sfc`). */
export function isRomhackingName(name: string): boolean {
  return /\(RHDN \d+\)/.test(name);
}

/**
 * The platforms a Romhacking.net patch is tied to: those whose games are one cartridge file the guest
 * can hold and patch. The scan finds each patch's platform by its base's checksum in their catalogues.
 */
export const RHDN_PLATFORMS: readonly string[] = [
  "nes",
  "fds",
  "snes",
  "satellaview",
  "n64",
  "gb",
  "gbc",
  "gba",
  "nds",
  "virtualboy",
  "pokemon-mini",
  "genesis",
  "sms",
  "gamegear",
  "sg1000",
  "sega32",
  "tg16",
  "supergrafx",
  "neo-geo-pocket",
  "neo-geo-pocket-color",
  "wonderswan",
  "wonderswan-color",
  "lynx",
  "atari2600",
  "atari7800",
  "colecovision",
  "msx",
];

/**
 * The largest base or result patched: the guest holds both whole and hands the result to the cache in
 * one base64 string (ADR-0101's measure: 32 MiB is a minute or two of a job).
 */
export const RHDN_MAX_BYTES = 32 * 1024 * 1024;

/** The copier header a patch made for a headered SNES or TurboGrafx-16 file expects before the ROM. */
export const COPIER_HEADER_BYTES = 512;

/** The iNES header before an NES file, which a patch made for a headerless file was made without. */
export const INES_HEADER_BYTES = 16;

/** The platforms whose catalogue files carry an iNES header. */
export const INES_PLATFORMS: readonly string[] = ["nes"];

/** How the base is put in the form the patch was made for, and the result back in the catalogue's. */
export interface RhdnForm {
  /**
   * 0; 512 zero bytes put before the base for a copier header, and taken off the result; or -16 for a
   * patch made for a headerless NES file: the base's iNES header taken off, and put back on the result.
   */
  header: number;
  /** The patch was made for a byte-swapped N64 file: each pair of bytes swapped before and after. */
  swap: boolean;
  /**
   * `smd`: the patch was made for a Mega Drive file as a Super Magic Drive copier keeps it, a 512-byte
   * header and each 16 KiB block's odd bytes before its even ones; the base is put so, and the result
   * back. Absent for every other form.
   */
  layout?: "smd";
}

/** The SMD copier header put before a Mega Drive file: its 16 KiB blocks, and the copier's marks. */
const SMD_HEADER_BYTES = 512;
const SMD_BLOCK = 16384;

function toSmd(base: Uint8Array): Uint8Array {
  if (base.length % SMD_BLOCK !== 0) throw new Error(`an SMD file is whole 16 KiB blocks, and the base is ${base.length} bytes`);
  const out = new Uint8Array(SMD_HEADER_BYTES + base.length);
  out[0] = Math.min(255, base.length / SMD_BLOCK);
  out[1] = 3;
  out[8] = 0xaa;
  out[9] = 0xbb;
  out[10] = 6;
  // A loop over every byte: only the Mega Drive files of SMD patches take it, a few MiB each.
  for (let block = 0; block < base.length; block += SMD_BLOCK) {
    const at = SMD_HEADER_BYTES + block;
    for (let i = 0; i < SMD_BLOCK / 2; i += 1) {
      out[at + i] = base[block + 2 * i + 1]!;
      out[at + SMD_BLOCK / 2 + i] = base[block + 2 * i]!;
    }
  }
  return out;
}

function fromSmd(file: Uint8Array): Uint8Array {
  const body = file.length - SMD_HEADER_BYTES;
  if (body <= 0 || body % SMD_BLOCK !== 0) throw new Error(`the patch made ${file.length} bytes, not an SMD file of whole 16 KiB blocks`);
  const out = new Uint8Array(body);
  for (let block = 0; block < body; block += SMD_BLOCK) {
    const at = SMD_HEADER_BYTES + block;
    for (let i = 0; i < SMD_BLOCK / 2; i += 1) {
      out[block + 2 * i + 1] = file[at + i]!;
      out[block + 2 * i] = file[at + SMD_BLOCK / 2 + i]!;
    }
  }
  return out;
}

/** One result the scan made and verified: what the build lists and publishes how to make. */
export interface RhdnPatch extends RhdnForm {
  /** `hack:<key>` or `translation:<key>`, Romhacking.net's own numbering. */
  id: string;
  kind: "hack" | "translation";
  /** The platform whose catalogue holds the base, where the build lists the result. */
  slug: string;
  /** What the game is named from: its Romhacking.net row ({@link rhdnTitle}). */
  row: RhdnRow;
  /** One of several patches of its archive, each listed as a game of its own and named by its file. */
  variant: boolean;
  /** The patch archive's entry in the big ZIP. */
  entry: KnownEntry;
  /** The patch's path in that archive, as the archive lists it. */
  member: string;
  format: PatchFormat;
  /** The base: a file of the catalogue (a game's of any kind), by its SHA-1. */
  base: { sha1: string; crc32: string; size: number };
  /** The result, hashed by the scan. */
  target: { sha1: string; crc32: string; md5: string; size: number };
}

/** What a Romhacking.net row says of the game it makes, as the scan read it from the database. */
export interface RhdnRow {
  /** The hack's title, or the translated game's. */
  title: string;
  /** The patch's version, as the row writes it (`1.1`, `v2.0f`), or "". */
  version: string;
  /** A translation's language, as Romhacking.net abbreviates it (`EN`), or "". */
  language: string;
}

/** A version a patch's file names: `v1.1`, `V1.4.5`, `Ver1.1.0`, `(v.1.2)`. */
const NAMED_VERSION = /(?<![a-z0-9])v(?:er(?:sion)?)?\s?\.?\s?(\d+(?:\.\d+)*[a-z]?)(?![a-z0-9.])/gi;

/**
 * The name a Romhacking.net game is listed under: a hack's title, or the base's (`baseTitle`) for a
 * translation or an untitled hack; its language, its version, a variant's file name, and its entry's
 * number (`Final Fantasy V (Japan) (En) (v1.1) (RHDN 353)`). **A variant's language and version are its
 * own patch file's when that names them** (`Magic Madness (Unl T+Fr).ips` is French, whatever the row
 * says; `languageNamed`), else the row's. A game in a known language keeps none of its base's language
 * tags: `Foo (Europe) (En,Fr,De)` translated into Spanish is in Spanish, not also in English.
 */
export function rhdnTitle(patch: Pick<RhdnPatch, "id" | "kind" | "row" | "member" | "variant">, baseTitle: string): string {
  const key = patch.id.slice(patch.id.indexOf(":") + 1);
  const label = patch.variant ? memberLabel(patch.member) : null;
  const versions = label === null ? [] : [...new Set([...label.replace(/_+/g, " ").matchAll(NAMED_VERSION)].map((match) => match[1]!))];
  const versionSaid = versions.length === 1 ? versions[0]! : patch.row.version.trim();
  const version = versionSaid === "" ? "" : ` (${/^v/i.test(versionSaid) ? versionSaid : `v${versionSaid}`})`;
  const rowLanguage = patch.row.language === "" ? null : patch.row.language.slice(0, 1).toUpperCase() + patch.row.language.slice(1).toLowerCase();
  const language = (label === null ? null : languageNamed(label)) ?? (patch.kind === "translation" ? rowLanguage : null);
  const named = patch.kind === "hack" && patch.row.title !== "" ? patch.row.title : language === null ? baseTitle : withoutLanguageTags(baseTitle);
  // A variant is named by its patch's file too, without brackets of its own.
  const variant = label === null ? "" : ` (${label.replace(/[()[\]]+/g, " ").replace(/[_\s]+/g, " ").trim()})`;
  return `${named}${language === null ? "" : ` (${language})`}${version}${variant} (RHDN ${key})`;
}

/** A title without its language lists (`(En)`, `(En,Fr,De)`). */
function withoutLanguageTags(title: string): string {
  let out = title;
  for (const group of parentheticals(title)) if (languagesIn(`(${group})`).length > 0) out = out.replace(`(${group})`, "");
  return out.replace(/\s+/g, " ").trim();
}

/** The file name of a member's path, without its extension. */
export function memberLabel(member: string): string {
  return member.slice(member.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
}

/** How to make one patched file, as `<slug>.romhacking.json` lists it. */
export interface RhdnRecipe extends RhdnForm {
  id: string;
  /** The patched file: the catalogue's checksums for it. */
  crc32: string;
  sha1: string;
  size: number;
  /** The base game's file, as the catalogue lists it, and its game's title. */
  base: { title: string; rom: string; sha1: string; crc32: string; size: number; kind?: ReleaseKind };
  entry: KnownEntry;
  member: string;
  format: PatchFormat;
}

/** `<slug>.romhacking.json`: the archive read, by archive.org's SHA-1 of it, and every patched file the platform lists. */
export interface RhdnFile {
  zip: string;
  zipSha1: string;
  patches: RhdnRecipe[];
}

export function prebuiltRomhackingName(slug: string): string {
  return `${slug}.romhacking.json`;
}

/** A name safe as a file name: no path separators or characters a file system refuses. */
function fileSafe(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, "-").trim();
}

/**
 * The records the import adds for the platform's Romhacking.net results: each whose base is a file
 * with that SHA-1 among `records` (a plain game's, or one of any kind, as a pirate copy or a revision
 * 1G1R does not list may be what a patch was made for), named from its row and its base's name
 * ({@link rhdnTitle}), with the base's extension,
 * and of its kind. One record a patched file: a result already listed, or made twice, adds nothing.
 */
export function rhdnRecords(patches: readonly RhdnPatch[], records: readonly DatRecord[]): DatRecord[] {
  const bases = new Map<string, DatRecord>();
  // A file is listed by its SHA-1, or by its CRC-32 and size when it has none (RetroAchievements' own).
  const listed = new Set<string>();
  for (const record of records) {
    if (record.sha1 !== "") listed.add(record.sha1.toLowerCase());
    else if (record.crc32 !== "" && record.size !== null) listed.add(`${record.crc32.toLowerCase()}:${record.size}`);
  }
  // A plain game's file first, so the base's extension is its.
  for (const plain of [true, false]) {
    for (const record of records) {
      if ((record.kind === undefined) !== plain || record.sha1 === "") continue;
      if (!bases.has(record.sha1.toLowerCase())) bases.set(record.sha1.toLowerCase(), record);
    }
  }
  const out: DatRecord[] = [];
  // A hack of a hack has another result for its base: passes until no more are listed, so it follows its base.
  let left = [...patches];
  for (let listedThisPass = true; listedThisPass && left.length > 0; ) {
    listedThisPass = false;
    const later: RhdnPatch[] = [];
    for (const patch of left) {
      const base = bases.get(patch.base.sha1.toLowerCase());
      const sha1 = patch.target.sha1.toLowerCase();
      if (base === undefined) {
        later.push(patch);
        continue;
      }
      if (listed.has(sha1) || listed.has(`${patch.target.crc32.toLowerCase()}:${patch.target.size}`)) continue;
      listed.add(sha1);
      listedThisPass = true;
      const title = rhdnTitle(patch, base.gameName);
      const record: DatRecord = {
        gameName: title,
        romName: `${fileSafe(title)}${extensionSuffix(base.romName)}`,
        size: patch.target.size,
        crc32: patch.target.crc32.toLowerCase(),
        md5: patch.target.md5.toLowerCase(),
        sha1,
        status: "",
        acceptable: true,
        authority: "romhacking",
        kind: patch.kind,
      };
      out.push(record);
      if (!bases.has(sha1)) bases.set(sha1, record);
    }
    left = later;
  }
  return out;
}

/**
 * How to make each Romhacking.net file the platform's stored games list: the patch, and its base
 * found among the games by SHA-1, a plain game's file first. What the build publishes as
 * `<slug>.romhacking.json`.
 */
export function rhdnRecipes(patches: readonly RhdnPatch[], games: readonly StoredGame[]): RhdnRecipe[] {
  const bases = new Map<string, RhdnRecipe["base"]>();
  const patched = new Set<string>();
  for (const plain of [true, false]) {
    for (const game of games) {
      if ((game.kind === undefined) !== plain) continue;
      for (const part of game.parts) {
        if (part.size === null || part.sha1 === "") continue;
        if (game.kind === "hack" || game.kind === "translation") patched.add(part.sha1);
        // The kind goes with a base of one, so a job makes a hack's base that is itself a patched file.
        if (!bases.has(part.sha1)) bases.set(part.sha1, { title: game.title, rom: part.rom, sha1: part.sha1, crc32: part.crc32, size: part.size, ...(game.kind === undefined ? {} : { kind: game.kind }) });
      }
    }
  }
  const out: RhdnRecipe[] = [];
  const seen = new Set<string>();
  for (const patch of patches) {
    const sha1 = patch.target.sha1.toLowerCase();
    const base = bases.get(patch.base.sha1.toLowerCase());
    if (base === undefined || !patched.has(sha1) || seen.has(sha1)) continue;
    seen.add(sha1);
    out.push({
      id: patch.id,
      crc32: patch.target.crc32.toLowerCase(),
      sha1,
      size: patch.target.size,
      base,
      entry: patch.entry,
      member: patch.member,
      format: patch.format,
      header: patch.header,
      swap: patch.swap,
      ...(patch.layout === undefined ? {} : { layout: patch.layout }),
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** The recipes of a `<slug>.romhacking.json`'s text, each checked for shape; any other entry is dropped. */
export function romhackingFile(text: string): RhdnFile {
  const parsed = JSON.parse(text) as Partial<RhdnFile> | null;
  const hex = (value: unknown, length: number): boolean => typeof value === "string" && value.length === length && /^[0-9a-f]+$/.test(value);
  const size = (value: unknown): boolean => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  const count = (value: unknown): boolean => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  if (typeof parsed?.zip !== "string" || !hex(parsed.zipSha1, 40) || !Array.isArray(parsed.patches)) throw new Error("not a Romhacking.net patch list");
  const patches = parsed.patches.filter(
    (entry): entry is RhdnRecipe =>
      typeof entry === "object" &&
      entry !== null &&
      typeof entry.id === "string" &&
      hex(entry.crc32, 8) &&
      hex(entry.sha1, 40) &&
      size(entry.size) &&
      typeof entry.member === "string" &&
      PATCH_FORMATS.includes(entry.format) &&
      (entry.header === 0 || entry.header === COPIER_HEADER_BYTES || entry.header === -INES_HEADER_BYTES) &&
      typeof entry.swap === "boolean" &&
      (entry.layout === undefined || entry.layout === "smd") &&
      typeof entry.entry === "object" &&
      entry.entry !== null &&
      typeof entry.entry.name === "string" &&
      count(entry.entry.localOffset) &&
      size(entry.entry.compressedSize) &&
      size(entry.entry.size) &&
      hex(entry.entry.crc32, 8) &&
      (entry.entry.method === 0 || entry.entry.method === 8) &&
      typeof entry.base === "object" &&
      entry.base !== null &&
      hex(entry.base.sha1, 40) &&
      hex(entry.base.crc32, 8) &&
      size(entry.base.size) &&
      typeof entry.base.rom === "string" &&
      typeof entry.base.title === "string" &&
      (entry.base.kind === undefined || EVERY_KIND.has(entry.base.kind)),
  );
  return { zip: parsed.zip, zipSha1: parsed.zipSha1 as string, patches };
}

/** Each pair of bytes swapped: N64's byte-swapped (`.v64`) order to and from the big-endian (`.z64`) one. */
function swapped(bytes: Uint8Array): Uint8Array {
  if (bytes.length % 2 !== 0) throw new Error(`a byte-swapped file is an even number of bytes, not ${bytes.length}`);
  const out = new Uint8Array(bytes.length);
  // Two strided copies through 16-bit views would need aligned buffers; a byte loop is what QuickJS
  // can do, and N64's are the only files that take it.
  for (let at = 0; at < bytes.length; at += 2) {
    out[at] = bytes[at + 1]!;
    out[at + 1] = bytes[at]!;
  }
  return out;
}

/** The base in the form the patch was made for: given a copier header, or byte-swapped. */
export function toPatchForm(base: Uint8Array, form: RhdnForm): Uint8Array {
  if (form.layout === "smd") return toSmd(base);
  if (form.swap) return swapped(base);
  if (form.header === 0) return base;
  if (form.header < 0) {
    if (base.length <= -form.header) throw new Error(`the base is ${base.length} bytes, no more than its ${-form.header}-byte header`);
    return base.subarray(-form.header);
  }
  const out = new Uint8Array(form.header + base.length);
  out.set(base, form.header);
  return out;
}

/** The patched file back in the catalogue's form: its copier header taken off, the base's iNES header put back on, or swapped back. */
export function fromPatchForm(target: Uint8Array, form: RhdnForm, base: Uint8Array): Uint8Array {
  if (form.layout === "smd") return fromSmd(target);
  if (form.swap) return swapped(target);
  if (form.header === 0) return target;
  if (form.header < 0) {
    const out = new Uint8Array(-form.header + target.length);
    out.set(base.subarray(0, -form.header));
    out.set(target, -form.header);
    return out;
  }
  if (target.length <= form.header) throw new Error(`the patch made ${target.length} bytes, no more than a ${form.header}-byte header`);
  return target.subarray(form.header);
}

/**
 * The platform's `<slug>.romhacking.json` from the built catalogue at `base`, checked by its hash; null
 * when the platform has none. Throws when the catalogue names one that cannot be had.
 */
export async function prebuiltRomhacking(host: Host, base: string, format: number, slug: string): Promise<RhdnFile | null> {
  if (!RHDN_PLATFORMS.includes(slug)) return null;
  const entry = (await prebuiltIndex(host, base, format)).platforms[slug]?.romhacking;
  if (entry === undefined) return null;
  const ref = await prebuiltFile(host, base, prebuiltRomhackingName(slug), entry, `romhacking-${slug}.json`);
  try {
    return romhackingFile(utf8Decode(await new BlobStore(host, LIBRARY_KEY).read(ref)));
  } finally {
    await Promise.resolve(host.cache.delete(ref)).catch(() => undefined);
  }
}
