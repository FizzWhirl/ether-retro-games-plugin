// Read Romhacking.net's hacks and translations from archive.org's frozen item of it, apply each patch
// to its base and keep what the result is (ADR-0105, `src/sources/romhacking.ts`).
//
// One file, `romhacking.scan.json.gz`, keeps:
//   - archive.org's SHA-1 of `rhdn_20240801.zip` and `romhacking.sql.zip`: while both are unchanged,
//     neither is read again (the item is a snapshot of a closed site);
//   - every hack and translation the database names a patch and a base checksum for, with where its
//     patch archive sits in the 12.6 GB ZIP (read once, from the ZIP's central directory, by range);
//   - each one's result against the catalogue base it was tied to, by `<id>:<base SHA-1>`: the
//     patched file's checksums, or why there is none. A result is not made again; only a row tied to a
//     base not tried before is read.
//
// A row is tied to a file of the built catalogue (`<catalogue-dir>`, the `catalogue-<format>` release's
// files), a game's of any kind, by a SHA-1 its `rominfo` names (the catalogue's, another source's of
// the same file, or an NES file's headerless one), else by a CRC-32 only one base has. The base's bytes
// come from archive.org's No-Intro sets of 2025 (one ZIP a system, each game a 7z), read by range and
// checked against the catalogue's SHA-1. The patch archive is read by range from the big ZIP, opened
// with `bsdtar` or `7z`, and its IPS, BPS, UPS, xdelta or PPF patch applied in the form `patchhints`
// and the checksums say; an archive of variants makes a game of each.
//
//   IA_ACCESS=… IA_SECRET=… node scripts/romhacking-scan.ts <scan-dir> <catalogue-dir> <minutes>
//
// The archive.org keys go in the `Authorization` header only, and are never printed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gunzipSync, gzipSync, inflateRawSync } from "node:zlib";

import { crc32 } from "../src/sources/crc32.ts";
import { applyPatch, patchFooter, patchFormat, type PatchFormat } from "../src/sources/patch.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { resolvePlatform } from "../src/sources/platforms.ts";
import { centralDirectoryOf, directoryEntries, entryNames, type KnownEntry } from "../src/sources/ranged-zip.ts";
import {
  COPIER_HEADER_BYTES,
  INES_HEADER_BYTES,
  INES_PLATFORMS,
  RHDN_ITEM,
  RHDN_MAX_BYTES,
  RHDN_PLATFORMS,
  RHDN_SQL_ZIP,
  RHDN_ZIP,
  fromPatchForm,
  memberLabel,
  rhdnTitle,
  rhdnUrl,
  toPatchForm,
  type RhdnForm,
  type RhdnPatch,
  type RhdnRow,
} from "../src/sources/romhacking.ts";
import { zipDirectory, zipMemberBytes } from "../src/testing/digest.ts";
import { catalogueGames } from "./catalogue-games.ts";

// ---------------------------------------------------------------------------------------------------
// The database
// ---------------------------------------------------------------------------------------------------

type Row = Record<string, string | null>;

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", "0": "\0", Z: "\x1a" };

/** Every row a MySQL dump's `INSERT INTO <table>` statements hold, by column name. */
export function sqlRows(text: string, table: string): Row[] {
  const out: Row[] = [];
  const head = `INSERT INTO \`${table}\` (`;
  for (let at = text.indexOf(head); at >= 0; at = text.indexOf(head, at)) {
    const close = text.indexOf(") VALUES", at);
    const columns = text.slice(at + head.length, close).split(",").map((column) => column.trim().replace(/^`|`$/g, ""));
    let i = close + ") VALUES".length;
    for (;;) {
      while (/\s/.test(text[i]!)) i += 1;
      if (text[i] !== "(") throw new Error(`${table}: a row does not start at ${i}`);
      i += 1;
      const values: Array<string | null> = [];
      for (;;) {
        while (text[i] === " ") i += 1;
        if (text[i] === "'") {
          i += 1;
          let value = "";
          for (;;) {
            const c = text[i]!;
            if (c === "\\") {
              value += ESCAPES[text[i + 1]!] ?? text[i + 1]!;
              i += 2;
            } else if (c === "'" && text[i + 1] === "'") {
              value += "'";
              i += 2;
            } else if (c === "'") {
              i += 1;
              break;
            } else {
              value += c;
              i += 1;
            }
          }
          values.push(value);
        } else {
          let end = i;
          while (text[end] !== "," && text[end] !== ")") end += 1;
          const raw = text.slice(i, end).trim();
          values.push(raw === "NULL" ? null : raw);
          i = end;
        }
        if (text[i] === ",") {
          i += 1;
          continue;
        }
        i += 1; // ")"
        break;
      }
      out.push(Object.fromEntries(columns.map((column, index) => [column, values[index] ?? null])));
      while (/\s/.test(text[i]!)) i += 1;
      if (text[i] === ",") {
        i += 1;
        continue;
      }
      break; // ";"
    }
    at = i;
  }
  return out;
}

/** The checksums a row's `rominfo` names: the file's and the ROM's SHA-1 when labelled, every other SHA-1, and every CRC-32. */
export interface RomInfo {
  fileSha1: string | null;
  romSha1: string | null;
  otherSha1: string[];
  crc32: string[];
}

export function romInfo(text: string | null | undefined): RomInfo {
  const body = text ?? "";
  const labelled = (label: string): string | null => new RegExp(`${label}\\s*SHA-?1\\s*:\\s*([0-9a-f]{40})`, "i").exec(body)?.[1]?.toLowerCase() ?? null;
  const fileSha1 = labelled("File");
  const romSha1 = labelled("ROM");
  const otherSha1 = [...body.matchAll(/SHA-?1\s*:\s*([0-9a-f]{40})/gi)].map((match) => match[1]!.toLowerCase()).filter((sha1) => sha1 !== fileSha1 && sha1 !== romSha1);
  const crc32 = [...new Set([...body.matchAll(/CRC-?32\s*:\s*([0-9a-f]{8})\b/gi)].map((match) => match[1]!.toLowerCase()))];
  return { fileSha1, romSha1, otherSha1: [...new Set(otherSha1)], crc32 };
}

/** One hack or translation the database names a patch and a base checksum for. */
export interface RhdnCandidate extends RhdnRow {
  id: string;
  kind: "hack" | "translation";
  /** The patch archive's path in the big ZIP, when it holds it. */
  path: string;
  hint: number;
  info: RomInfo;
  entry: KnownEntry | null;
  /** The game the row is of, as Romhacking.net titles it, and the No-Intro name its `rominfo` matched ("" when none). */
  game: string;
  match: string;
}

/** The text of an HTML-escaped title, as the database stores some. */
function unescaped(text: string): string {
  return text
    .replace(/&#0?39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

/**
 * The database's hacks and translations with a patch file and a base checksum, each with its patch
 * archive's entry in the big ZIP (`entries`, by `<top folder>/<file name>`).
 */
export function candidatesOf(sql: string, entries: ReadonlyMap<string, KnownEntry>): RhdnCandidate[] {
  const games = new Map(sqlRows(sql, "gamedata").map((row) => [row.gamekey ?? "", unescaped(row.gametitle ?? "")]));
  const languages = new Map(sqlRows(sql, "language").map((row) => [row.id ?? "", row.abbrev ?? ""]));
  const out: RhdnCandidate[] = [];
  const add = (kind: "hack" | "translation", key: string | null | undefined, title: string, version: string | null | undefined, language: string, file: string | null | undefined, row: Row): void => {
    if (key == null || file == null || file === "" || row.nofile === "1") return;
    const info = romInfo(row.rominfo);
    if (info.fileSha1 === null && info.romSha1 === null && info.otherSha1.length === 0 && info.crc32.length === 0) return;
    const path = `${kind === "hack" ? "hacks" : "translations"}/${file}`;
    const match = /Database match:[ \t]*([^\r\n]+)/i.exec(row.rominfo ?? "")?.[1]?.trim() ?? "";
    out.push({ id: `${kind}:${key}`, kind, title, version: (version ?? "").trim(), language, path, hint: Number(row.patchhint ?? 0), info, entry: entries.get(path) ?? null, game: games.get(row.gamekey ?? "") ?? "", match });
  };
  for (const row of sqlRows(sql, "Hacks")) add("hack", row.hackkey, unescaped(row.hacktitle ?? ""), row.version, "", row.filename, row);
  for (const row of sqlRows(sql, "transdata")) add("translation", row.transkey, games.get(row.gamekey ?? "") ?? "", row.patchver, languages.get(row.language ?? "") ?? "", row.patchfile, row);
  return out;
}

/** The big ZIP's patch archives, by `<top folder>/<file name>` (`hacks/[609]x.zip` for `hacks/nes/patches/[609]x.zip`). */
export function patchEntries(directory: Uint8Array): Map<string, KnownEntry> {
  const out = new Map<string, KnownEntry>();
  for (const entry of directoryEntries(directory)) {
    const name = entryNames(entry)[0] ?? "";
    const match = /^(hacks|translations)\/[^/]+\/patches\/([^/]+)$/.exec(name);
    if (match === null) continue;
    out.set(`${match[1]}/${match[2]}`, {
      name,
      localOffset: entry.localOffset,
      compressedSize: entry.compressedSize,
      size: entry.size,
      crc32: (entry.crc32 >>> 0).toString(16).padStart(8, "0"),
      method: entry.method,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Ties, forms and choices
// ---------------------------------------------------------------------------------------------------

/** A file of the catalogue (a game's of any kind, a plain game's first), and its platform. */
export interface Base {
  slug: string;
  title: string;
  rom: string;
  sha1: string;
  crc32: string;
  size: number;
}

/**
 * How a row was tied to its base: the checksum that matched. `alt` is another trusted source's SHA-1
 * of the same file (`StoredPart.altSha1`, an NES file under another iNES header most often), and
 * `headerless` No-Intro's SHA-1 or CRC-32 of an NES file without its iNES header, the file patched
 * being headerless; `headerless-rom` the ROM's, beside a file's with a header.
 */
export type Matched = "file" | "rom" | "other" | "crc32" | "alt" | "headerless" | "headerless-rom";

/** The catalogue's files by SHA-1, by CRC-32, by another source's SHA-1, and NES files by their headerless checksums. */
export interface Bases {
  bySha1: Map<string, Base>;
  byCrc32: Map<string, Base[]>;
  byAlt: Map<string, Base>;
  byHeaderless: Map<string, Base>;
}

/** One No-Intro file without its iNES header, as the NES DAT lists it beside the headered one: its game's name and checksums. */
export interface Headerless {
  stem: string;
  sha1: string;
  crc32: string;
}

/** The headerless files (`.unh`) a No-Intro NES DAT in clrmamepro's format lists. */
export function headerlessOf(dat: string): Headerless[] {
  const out: Headerless[] = [];
  for (const match of dat.matchAll(/rom \( name "((?:[^"\\]|\\.)+)\.unh" size \d+ crc ([0-9A-Fa-f]{8}) (?:md5 [0-9A-Fa-f]{32} )?sha1 ([0-9A-Fa-f]{40})/g)) {
    out.push({ stem: match[1]!, crc32: match[2]!.toLowerCase(), sha1: match[3]!.toLowerCase() });
  }
  return out;
}

type CatalogueGame = { title: string; kind?: string; parts: ReadonlyArray<{ rom: string; sha1: string; crc32: string; size: number | null; altSha1?: readonly string[] }> };

/**
 * The catalogue's files as bases: every game's, of any kind (a pirate copy, a bad dump or a revision
 * 1G1R does not list may be what a patch was made for), a plain game's first where two share a file.
 * `headerless` gives a platform's headerless checksums by the name of the headered file's game.
 */
export function basesOf(platforms: ReadonlyArray<[string, ReadonlyArray<CatalogueGame>]>, headerless: ReadonlyMap<string, readonly Headerless[]> = new Map()): Bases {
  const bases: Bases = { bySha1: new Map(), byCrc32: new Map(), byAlt: new Map(), byHeaderless: new Map() };
  for (const [slug, games] of platforms) {
    const byStem = new Map<string, Base>();
    for (const plain of [true, false]) {
      for (const game of games) {
        if ((game.kind === undefined) !== plain) continue;
        for (const part of game.parts) {
          if (part.sha1 === "" || part.size === null) continue;
          const base: Base = { slug, title: game.title, rom: part.rom, sha1: part.sha1.toLowerCase(), crc32: part.crc32.toLowerCase(), size: part.size };
          if (bases.bySha1.has(base.sha1)) continue;
          bases.bySha1.set(base.sha1, base);
          if (base.crc32 !== "") bases.byCrc32.set(base.crc32, [...(bases.byCrc32.get(base.crc32) ?? []), base]);
          for (const alt of part.altSha1 ?? []) if (!bases.byAlt.has(alt.toLowerCase())) bases.byAlt.set(alt.toLowerCase(), base);
          const stem = part.rom.replace(/\.[^.]+$/, "");
          if (!byStem.has(stem)) byStem.set(stem, base);
        }
      }
    }
    for (const file of headerless.get(slug) ?? []) {
      const base = byStem.get(file.stem);
      if (base === undefined) continue;
      if (!bases.byHeaderless.has(file.sha1)) bases.byHeaderless.set(file.sha1, base);
      if (!bases.byHeaderless.has(file.crc32)) bases.byHeaderless.set(file.crc32, base);
    }
  }
  return bases;
}

/**
 * The base a row names: by a SHA-1 its `rominfo` gives (the file's, the ROM's, then any), as the
 * catalogue's file, another source's of it, or an NES file's headerless one; else by a CRC-32 only one
 * base has, or an NES file's headerless CRC-32.
 */
export function tieBase(info: RomInfo, bases: Bases): { base: Base; matched: Matched } | null {
  const tries: Array<[string | null, Matched]> = [[info.fileSha1, "file"], [info.romSha1, "rom"], ...info.otherSha1.map((sha1): [string, Matched] => [sha1, "other"])];
  for (const [sha1, matched] of tries) {
    const base = sha1 === null ? undefined : bases.bySha1.get(sha1);
    if (base !== undefined) return { base, matched };
  }
  for (const [sha1] of tries) {
    const base = sha1 === null ? undefined : bases.byAlt.get(sha1);
    if (base !== undefined) return { base, matched: "alt" };
  }
  // The ROM's headerless checksum, beside a file's that differed, says the file had a header.
  const fileHeadered = info.fileSha1 !== null && info.fileSha1 !== info.romSha1;
  for (const [sha1, how] of tries) {
    const base = sha1 === null ? undefined : bases.byHeaderless.get(sha1);
    if (base !== undefined) return { base, matched: how === "rom" && fileHeadered ? "headerless-rom" : "headerless" };
  }
  for (const crc of info.crc32) {
    const found = bases.byCrc32.get(crc) ?? [];
    const distinct = new Set(found.map((base) => base.sha1));
    if (distinct.size === 1) return { base: found[0]!, matched: "crc32" };
  }
  for (const crc of info.crc32) {
    const base = bases.byHeaderless.get(crc);
    if (base !== undefined) return { base, matched: "headerless" };
  }
  return null;
}

/** The platforms whose files a copier may have put a 512-byte header before. */
const COPIER_PLATFORMS = new Set(["snes", "satellaview", "tg16", "supergrafx"]);

/** `patchhints`' ids (Romhacking.net's table of them). */
const HINT = { header: 3, noHeader: 4, interleavedHeader: 5, interleavedNoHeader: 6, byteSwapped: 7, bin: 8, smd: 9, iso: 10, binCue: 11, customPatcher: 12, tgHeader: 13, tgNoHeader: 14 } as const;

/**
 * The forms to try the base in, first the one `patchhints` and the checksums say; or why the row is
 * left out. A BPS, UPS or xdelta patch is then held to what it says it was made from, so it may take
 * the other form; an IPS or PPF patch takes the first.
 */
export function formsFor(hint: number, base: Base, matched: Matched, info: RomInfo): RhdnForm[] | string {
  if (hint === HINT.iso || hint === HINT.binCue) return "made for a disc";
  if (hint === HINT.customPatcher) return "needs its own patcher";
  if (hint === HINT.interleavedHeader || hint === HINT.interleavedNoHeader) return "made for an interleaved SNES file";

  if (base.size > RHDN_MAX_BYTES) return `its base is over ${RHDN_MAX_BYTES / 1024 / 1024} MiB`;
  const plain: RhdnForm = { header: 0, swap: false };
  const headered: RhdnForm = { header: COPIER_HEADER_BYTES, swap: false };
  if (hint === HINT.byteSwapped) return base.slug === "n64" ? [{ header: 0, swap: true }] : "made for a byte-swapped file of a platform that has none";
  if (hint === HINT.smd) return base.slug === "genesis" && base.size % 16384 === 0 ? [{ header: 0, swap: false, layout: "smd" }] : "made for an SMD (interleaved) file of another platform or size";
  if (INES_PLATFORMS.includes(base.slug)) {
    // The catalogue's NES files carry an iNES header; most patches were made for such a file, some for
    // the ROM without it, which the hint or a headerless checksum of the file says.
    const stripped: RhdnForm = { header: -INES_HEADER_BYTES, swap: false };
    if (hint === HINT.noHeader) return [stripped, plain];
    if (hint === HINT.header) return [plain, stripped];
    return matched === "headerless" ? [stripped, plain] : [plain, stripped];
  }
  // The dumped file differed from the ROM the catalogue holds: it carried a header (or N64's other order).
  const fileDiffered = matched === "rom" && info.fileSha1 !== null && info.fileSha1 !== info.romSha1;
  if (COPIER_PLATFORMS.has(base.slug)) {
    if (hint === HINT.header || hint === HINT.tgHeader) return [headered, plain];
    if (hint === HINT.noHeader || hint === HINT.tgNoHeader) return [plain, headered];
    return fileDiffered ? [headered, plain] : [plain, headered];
  }
  if (fileDiffered) return base.slug === "n64" ? [{ header: 0, swap: true }, plain] : "made for a file with a header the catalogue's lacks";
  return [plain];
}

/** One file of a patch archive. */
export interface ArchiveFile {
  name: string;
  bytes: Uint8Array;
}

/** What a patch made of a base, in the catalogue's form. */
export interface Made {
  member: string;
  format: PatchFormat;
  form: RhdnForm;
  bytes: Uint8Array;
}

const OTHER_FORMATS: Array<[RegExp, string]> = [
  [/^%XDELTA/, "xdelta1"],
  [/^APS1/, "APS"],
  [/^NINTENDO64PATCH|^APS10/, "APS"],
  [/^NINJA/, "NINJA"],
];

/** The name of a format the patcher does not read, by its magic, or null. */
function otherFormat(bytes: Uint8Array): string | null {
  const head = String.fromCharCode(...bytes.subarray(0, 16));
  return OTHER_FORMATS.find(([magic]) => magic.test(head))?.[1] ?? null;
}

const HEADERED_NAME = /(?<!un|no[ _-]?|without[ _-]?)header(?:ed)?\b|\(h\)|\[h\]|\.smc\b/i;
const HEADERLESS_NAME = /\b(?:un|no[ _-]?|without[ _-]?)header(?:ed)?\b|headerless|\.sfc\b/i;

/** A patch that is applied with or after another: a part of a sequence. */
const PART_NAME = /\b(?:part|step|disk|disc)\s*[0-9a-d]\b|\b\d\s*of\s*\d\b|\bapply\s*(?:after|first|second|then)\b|^\s*\d{1,2}\s*[-._)]\s/i;
/** A patch applied on top of the main one, when wanted. */
const ADDON_NAME = /\b(?:add-?ons?|addendum|optional|extras?|bonus|bug\s*fix(?:es)?|fix(?:es)?|patch\s*fix|update)\b/i;

/** The regions a name says, by No-Intro's and GoodTools' words. */
function regionsOf(name: string): Set<string> {
  const words = new Set(name.toLowerCase().split(/[^a-z0-9]+/));
  const out = new Set<string>();
  if (["usa", "us", "u", "ntsc"].some((word) => words.has(word))) out.add("usa");
  if (["japan", "jap", "jp", "j", "jpn"].some((word) => words.has(word))) out.add("japan");
  if (["europe", "eur", "eu", "e", "pal"].some((word) => words.has(word))) out.add("europe");
  return out;
}

/**
 * The patches of an archive that make files of the row, applied to the base: each IPS, BPS, UPS,
 * xdelta or PPF file is tried in the forms `forms` names (BPS, UPS and xdelta, which say what they were
 * made from, in each until one applies; IPS and PPF, which do not, in the first). When they make one
 * result, it is that; when they make several, the one whose name says the header the form has, or the
 * main patch beside its small optional extras. Otherwise each is a variant of its own, listed as its
 * own game, when none is a part of a sequence; an add-on, a patch whose name says another region than
 * `baseTitle`'s, and an IPS or PPF patch under an eighth of the largest such are left out. Throws,
 * saying why, when there is no patch, it is of another format, or none remains.
 */
export function makeFrom(files: readonly ArchiveFile[], base: Uint8Array, forms: readonly RhdnForm[], baseTitle = ""): Made[] {
  const patches = files.filter((file) => patchFormat(file.bytes) !== null);
  if (patches.length === 0) {
    const others = [...new Set(files.map((file) => otherFormat(file.bytes)).filter((name) => name !== null))];
    throw new Error(others.length > 0 ? `a patch of another format (${others.join(", ")})` : "no patch in its archive");
  }
  const made: Made[] = [];
  const failures: string[] = [];
  const unchecked = (format: PatchFormat): boolean => format === "ips" || format === "ppf";
  for (const file of patches) {
    const format = patchFormat(file.bytes)!;
    const footer = patchFooter(file.bytes);
    for (const form of unchecked(format) ? forms.slice(0, 1) : forms) {
      const source = toPatchForm(base, form);
      if (footer !== null && (footer.sourceSize !== source.length || footer.sourceCrc32 !== crc32(source))) {
        failures.push("made for another base");
        continue;
      }
      try {
        const target = applyPatch(source, file.bytes);
        if (footer !== null && crc32(target) !== footer.targetCrc32) {
          failures.push("its result is not its footer's");
          continue;
        }
        made.push({ member: file.name, format, form, bytes: fromPatchForm(target, form, base) });
        break;
      } catch (caught) {
        failures.push(caught instanceof Error ? caught.message : String(caught));
      }
    }
  }
  if (made.length === 0) throw new Error([...new Set(failures)].join("; ") || "no patch applied");
  made.sort((a, b) => a.member.localeCompare(b.member));
  const digests = new Map(made.map((one) => [one, sha1Hex(one.bytes)]));
  const distinct = (list: readonly Made[]): Made[] => list.filter((one, at) => list.findIndex((other) => digests.get(other) === digests.get(one)) === at);
  const results = distinct(made);
  if (results.length === 1) return results;
  // A form with a header: a copier's before an SNES file, or the iNES header an NES file keeps unless stripped.
  const ines = forms.some((form) => form.header < 0);
  const header = ines ? made[0]!.form.header === 0 : made[0]!.form.header > 0;
  const named = made.filter((one) => (header ? HEADERED_NAME.test(one.member) && !HEADERLESS_NAME.test(one.member) : HEADERLESS_NAME.test(one.member)));
  if (named.length > 0 && distinct(named).length === 1) return [named[0]!];
  // One patch and its optional extras: the main patch at least eight times the size of every other.
  const sizes = new Map(patches.map((file) => [file.name, file.bytes.length]));
  const bySize = [...made].sort((a, b) => sizes.get(b.member)! - sizes.get(a.member)!);
  const largest = bySize[0]!;
  if (bySize.slice(1).every((one) => sizes.get(largest.member)! >= 8 * sizes.get(one.member)! && digests.get(one) !== digests.get(largest))) return [largest];
  // Variants, each its own game: never the parts of a sequence, which are applied together.
  const spoken = (one: Made): string => one.member.replace(/[_]+/g, " ");
  if (made.some((one) => PART_NAME.test(memberLabel(spoken(one))))) throw new Error(`${results.length} patches making different files, parts of a sequence`);
  const regions = regionsOf(baseTitle.replace(/^[^(]*/, ""));
  const world = /\(World\)|\bWorld\b/i.test(baseTitle);
  const revision = revisionOf(baseTitle) ?? 0;
  const largestUnchecked = Math.max(0, ...made.filter((one) => unchecked(one.format)).map((one) => sizes.get(one.member)!));
  const variants = distinct(
    made.filter((one) => {
      const name = spoken(one);
      if (ADDON_NAME.test(name)) return false;
      // A patch named for the other form (headered or not), or for another revision or region of the game, is not for this base.
      if (header ? HEADERLESS_NAME.test(name) : HEADERED_NAME.test(name) && !HEADERLESS_NAME.test(name)) return false;
      const says = revisionOf(memberLabel(name));
      if (says !== null && says !== revision) return false;
      const regionsSaid = regionsOf(memberLabel(name));
      if (regionsSaid.size > 0 && !world && regions.size > 0 && ![...regionsSaid].some((region) => regions.has(region))) return false;
      return !unchecked(one.format) || 8 * sizes.get(one.member)! >= largestUnchecked;
    }),
  );
  if (variants.length === 0) throw new Error(`${results.length} patches making different files, add-ons or for other bases`);
  // Past a dozen, an archive is options to combine (difficulty by difficulty, stat by stat), not games.
  if (variants.length > MAX_VARIANTS) throw new Error(`${variants.length} patches making different files, options to combine`);
  return variants;
}

/** The most variants of one archive listed as games of their own. */
export const MAX_VARIANTS = 12;

/** The revision a name says (`Rev 1`, `Rev A`, `PRG1`, `(V1.1)` is not one), as a number: A and 1 are 1; null when it says none. */
function revisionOf(name: string): number | null {
  const match = /\b(?:rev(?:ision)?[\s-]*(?:prg)?|prg)\s*([0-9a-d])\b/i.exec(name);
  if (match === null) return null;
  const value = match[1]!.toLowerCase();
  return /[a-d]/.test(value) ? value.charCodeAt(0) - 96 : Number(value);
}

const digest = (algorithm: string, bytes: Uint8Array): string => createHash(algorithm).update(bytes).digest("hex");
const sha1Hex = (bytes: Uint8Array): string => digest("sha1", bytes);

// ---------------------------------------------------------------------------------------------------
// The scan's file
// ---------------------------------------------------------------------------------------------------

/**
 * The rules a result was made by: raised when the scan ties, forms or chooses differently, so a row it
 * could not make is tried again by the new rules (a made result is kept: its checksums are the file's).
 */
export const RHDN_SCAN_RULES = 5;

/**
 * A result as the scan keeps it: what the build lists but its row, which the build takes from the
 * scan's candidates, and whether it is a variant, which its key says (`<id>:<base SHA-1>#<member>`).
 * `title` is the name it had when made, as a hack of it is made on it.
 */
export type RhdnScanResult = Omit<RhdnPatch, "row" | "variant"> & { title: string };

export interface RhdnScan {
  zipSha1: string;
  sqlSha1: string;
  rules?: number;
  candidates: RhdnCandidate[];
  /** By `<id>:<base SHA-1>`: the result, or why there is none (`retry` when it was the network's fault). */
  results: Record<string, RhdnScanResult | { error: string; retry?: boolean }>;
}

export const RHDN_SCAN_NAME = "romhacking.scan.json.gz";

export function readRhdnScan(dir: string): RhdnScan {
  const path = join(dir, RHDN_SCAN_NAME);
  if (!existsSync(path)) return { zipSha1: "", sqlSha1: "", candidates: [], results: {} };
  return JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as RhdnScan;
}

function writeRhdnScan(dir: string, scan: RhdnScan): void {
  writeFileSync(join(dir, RHDN_SCAN_NAME), gzipSync(JSON.stringify(scan)));
}

/**
 * The scan's results by platform: each verified one, for the build to list where its base is held,
 * with its row and whether it is a variant, from which the build names it (`rhdnTitle`).
 */
export function rhdnPatchesFromScan(scan: RhdnScan): Record<string, RhdnPatch[]> {
  const rows = new Map(scan.candidates.map((candidate) => [candidate.id, { title: candidate.title, version: candidate.version, language: candidate.language }]));
  const out: Record<string, RhdnPatch[]> = {};
  for (const [key, result] of Object.entries(scan.results)) {
    if ("error" in result) continue;
    const { title: _made, ...patch } = result;
    const row = rows.get(result.id) ?? { title: "", version: "", language: "" };
    (out[result.slug] ??= []).push({ ...patch, row, variant: /^[^:]+:[^:]+:[0-9a-f]{40}#/.test(key) });
  }
  for (const list of Object.values(out)) list.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

// ---------------------------------------------------------------------------------------------------
// The network
// ---------------------------------------------------------------------------------------------------

/** A remote file read by range, with archive.org's keys when given; a redirect is followed with them. */
export class Remote {
  private located: string | null = null;
  readonly url: string;
  private readonly headers: Record<string, string>;

  constructor(url: string, headers: Record<string, string>) {
    this.url = url;
    this.headers = headers;
  }

  async range(offset: number, length: number): Promise<Uint8Array> {
    return await this.get(`bytes=${offset}-${offset + length - 1}`);
  }

  async tail(length: number): Promise<{ bytes: Uint8Array; total: number }> {
    const { bytes, total } = await this.getWithTotal(`bytes=-${length}`);
    return { bytes, total };
  }

  private async get(range: string): Promise<Uint8Array> {
    return (await this.getWithTotal(range)).bytes;
  }

  private async getWithTotal(range: string): Promise<{ bytes: Uint8Array; total: number }> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        let url = this.located ?? this.url;
        for (let hop = 0; hop < 5; hop += 1) {
          const response = await fetch(url, { headers: { ...this.headers, Range: range }, redirect: "manual", signal: AbortSignal.timeout(120_000) });
          if (response.status >= 300 && response.status < 400) {
            url = new URL(response.headers.get("location") ?? "", url).toString();
            continue;
          }
          if (response.status !== 206) throw new Error(`HTTP ${response.status}`);
          this.located = url;
          const total = Number(/\/(\d+)\s*$/.exec(response.headers.get("content-range") ?? "")?.[1] ?? Number.NaN);
          return { bytes: new Uint8Array(await response.arrayBuffer()), total };
        }
        throw new Error("too many redirects");
      } catch (caught) {
        this.located = null;
        if (attempt >= 4) throw caught;
        await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
      }
    }
  }

  async whole(): Promise<Uint8Array> {
    let url = this.url;
    for (let hop = 0; hop < 5; hop += 1) {
      const response = await fetch(url, { headers: this.headers, redirect: "manual", signal: AbortSignal.timeout(600_000) });
      if (response.status >= 300 && response.status < 400) {
        url = new URL(response.headers.get("location") ?? "", url).toString();
        continue;
      }
      if (!response.ok) throw new Error(`${this.url}: HTTP ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    }
    throw new Error(`${this.url}: too many redirects`);
  }

  /** A ZIP's central directory, from its tail. */
  async directory(): Promise<Uint8Array> {
    const tail = await this.tail(128 * 1024);
    const where = centralDirectoryOf(tail.bytes);
    const tailStart = tail.total - tail.bytes.length;
    if (where.offset >= tailStart) return tail.bytes.subarray(where.offset - tailStart, where.offset - tailStart + where.size);
    return await this.range(where.offset, where.size);
  }

  /** One member's bytes, from its local header on, inflated. */
  async member(entry: Pick<KnownEntry, "localOffset" | "compressedSize" | "method" | "name">): Promise<Uint8Array> {
    const slack = 30 + 4096;
    const bytes = await this.range(entry.localOffset, slack + entry.compressedSize);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== 0x04034b50) throw new Error(`${entry.name}: no local header where the directory says`);
    const start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
    const data = bytes.subarray(start, start + entry.compressedSize);
    if (data.length !== entry.compressedSize) throw new Error(`${entry.name}: its header is longer than read`);
    if (entry.method === 0) return data;
    if (entry.method === 8) return new Uint8Array(inflateRawSync(data));
    throw new Error(`${entry.name}: compression method ${entry.method}`);
  }
}

function countFiles(dir: string): number {
  let count = 0;
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const kind = lstatSync(path);
    count += kind.isDirectory() ? countFiles(path) : kind.isFile() ? 1 : 0;
  }
  return count;
}

/** The files of an archive (ZIP, RAR or 7z), opened by `bsdtar` or `7z` in a directory of its own. */
export function archiveFiles(bytes: Uint8Array, name: string): ArchiveFile[] {
  const dir = mkdtempSync(join(tmpdir(), "rhdn-"));
  try {
    const file = join(dir, `archive${/\.[a-z0-9]+$/i.exec(name)?.[0] ?? ".zip"}`);
    writeFileSync(file, bytes);
    const out = join(dir, "out");
    mkdirSync(out);
    // libarchive's bsdtar first: it reads RAR, which a 7-Zip built without the unRAR codec does not;
    // then 7z, for what bsdtar refuses. A partly broken archive may still have given its patch.
    const opened = (command: string, args: string[]): boolean => {
      try {
        execFileSync(command, args, { stdio: ["ignore", "ignore", "ignore"], timeout: 120_000 });
      } catch {
        // judged by what it extracted
      }
      return countFiles(out) > 0;
    };
    if (!opened("bsdtar", ["-xf", file, "-C", out]) && !opened("7z", ["x", "-y", "-bso0", "-bsp0", "-p-", `-o${out}`, file])) {
      throw new Error("its archive could not be opened");
    }
    const files: ArchiveFile[] = [];
    const walk = (at: string): void => {
      for (const entry of readdirSync(at)) {
        const path = join(at, entry);
        const kind = lstatSync(path);
        if (kind.isSymbolicLink()) continue;
        if (kind.isDirectory()) walk(path);
        else files.push({ name: relative(out, path).split("\\").join("/"), bytes: new Uint8Array(readFileSync(path)) });
      }
    };
    walk(out);
    return files;
  } finally {
    // A killed extractor's child may still be writing as the directory goes: retried, and a directory
    // left behind is no reason to lose what was read.
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // left in the temporary directory
    }
  }
}

/**
 * The iNES headers an older dump of an NES file may carry where No-Intro's carries `header`: the same
 * PRG and CHR sizes, mapper and mirroring, without NES 2.0's fields (byte 7's low bits and bytes 8 to
 * 15) as an iNES 1.0 header writes them, or with byte 7 cleared too.
 */
export function inesHeaders(header: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const flags7 of [header[7]! & 0xf0, 0]) {
    for (const keepTail of [false, true]) {
      const candidate = new Uint8Array(INES_HEADER_BYTES);
      candidate.set(header.subarray(0, 7));
      candidate[7] = flags7;
      if (keepTail) candidate.set(header.subarray(8, 16), 8);
      if (!out.some((seen) => seen.every((byte, at) => byte === candidate[at]))) out.push(candidate);
    }
  }
  return out;
}

/** The catalogue platforms a folder of the big ZIP (`hacks/<folder>/…`) holds the patches of. */
const FOLDER_SLUGS: Readonly<Record<string, readonly string[]>> = {
  nes: ["nes"],
  fds: ["fds"],
  snes: ["snes", "satellaview"],
  n64: ["n64"],
  gameboy: ["gb", "gbc"],
  gba: ["gba"],
  ds: ["nds"],
  vb: ["virtualboy"],
  genesis: ["genesis"],
  "32x": ["sega32"],
  sms: ["sms"],
  gamegear: ["gamegear"],
  sg1k: ["sg1000"],
  tg16: ["tg16"],
  sgfx: ["supergrafx"],
  msx: ["msx"],
  ws: ["ws", "wsc"],
  ngpc: ["ngpc", "ngp"],
  lynx: ["lynx"],
  cole: ["coleco"],
  "2600": ["a2600"],
  pokemin: ["pokemon-mini"],
};

/**
 * A title as compared: lower case, no parenthesised tags, no article (No-Intro's "Legend of Zelda, The -
 * …" against "The Legend of Zelda - …"), letters and digits only.
 */
function titleKey(title: string): string {
  return title
    .replace(/\s*[([][^)\]]*[)\]]/g, "")
    .replace(/,\s*(?:the|a|an)\b/gi, "")
    .replace(/^\s*(?:the|a|an)\s+/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

const titleIndexes = new WeakMap<object, Map<string, Base[]>>();

/** At most this many files of a title are read for one row: a game's regions and revisions, not a series. */
const MAX_TITLE_BASES = 8;

/**
 * The catalogue's files a row's game may be on its platform, by title: the No-Intro name its `rominfo`
 * matched, else Romhacking.net's title of the game, each against the catalogue's titles without their tags.
 */
export function basesByTitle(candidate: Pick<RhdnCandidate, "entry" | "game" | "match">, platforms: ReadonlyArray<[string, ReadonlyArray<CatalogueGame>]>, bases: Bases): Base[] {
  let index = titleIndexes.get(platforms);
  if (index === undefined) {
    index = new Map();
    for (const [slug, games] of platforms) {
      for (const game of games) {
        if (game.parts.length !== 1) continue;
        const base = bases.bySha1.get(game.parts[0]!.sha1.toLowerCase());
        if (base === undefined || base.size > RHDN_MAX_BYTES) continue;
        for (const key of new Set([`${slug}\0${game.title}`, `${slug}\0${titleKey(game.title)}`])) {
          const list = index.get(key) ?? [];
          if (!list.some((one) => one.sha1 === base.sha1)) list.push(base);
          index.set(key, list);
        }
      }
    }
    titleIndexes.set(platforms, index);
  }
  const folder = candidate.entry?.name.split("/")[1] ?? "";
  const out: Base[] = [];
  for (const slug of FOLDER_SLUGS[folder] ?? []) {
    const exact = candidate.match === "" ? [] : (index.get(`${slug}\0${candidate.match}`) ?? []);
    const named = exact.length > 0 ? exact : [candidate.match, candidate.game].filter((one) => one !== "").flatMap((one) => index.get(`${slug}\0${titleKey(one)}`) ?? []);
    for (const base of named) if (!out.some((one) => one.sha1 === base.sha1)) out.push(base);
  }
  return out.slice(0, MAX_TITLE_BASES);
}

/**
 * Each form an older dump of a file of `slug` took that a job can put the catalogue's file in, with
 * its checksums, or why a job cannot: the file itself, a copier header before it (SNES, PC Engine), N64's
 * byte-swapped order, a Mega Drive file as a Super Magic Drive kept it, and an NES file without its iNES
 * header; and N64's little-endian order and an NES file's iNES 1.0 header, which a job does not make.
 */
export function olderForms(slug: string, bytes: Uint8Array): Array<{ sha1: string; crc32: string; form: RhdnForm | string }> {
  const forms: Array<RhdnForm | [Uint8Array, string]> = [{ header: 0, swap: false }];
  if (COPIER_PLATFORMS.has(slug)) forms.push({ header: COPIER_HEADER_BYTES, swap: false });
  if (slug === "n64") {
    forms.push({ header: 0, swap: true });
    const little = new Uint8Array(bytes.length - (bytes.length % 4));
    for (let at = 0; at < little.length; at += 4) little.set([bytes[at + 3]!, bytes[at + 2]!, bytes[at + 1]!, bytes[at]!], at);
    forms.push([little, "made for N64's little-endian order (.n64), which a job does not make"]);
  }
  if (slug === "genesis" && bytes.length % 16384 === 0) forms.push({ header: 0, swap: false, layout: "smd" });
  if (INES_PLATFORMS.includes(slug) && isInes(bytes)) {
    forms.push({ header: -INES_HEADER_BYTES, swap: false });
    for (const header of inesHeaders(bytes.subarray(0, INES_HEADER_BYTES)).slice(1)) {
      const other = bytes.slice();
      other.set(header);
      forms.push([other, "made for an NES file under an older iNES header, which a job does not write"]);
    }
  }
  return forms.map((form) => {
    const made = Array.isArray(form) ? form[0] : toPatchForm(bytes, form);
    return { sha1: sha1Hex(made), crc32: crc32(made), form: Array.isArray(form) ? form[1] : form };
  });
}

/** archive.org's names for the 2025 No-Intro ZIPs of a platform whose libretro name differs. */
const NO_INTRO_2025: Readonly<Record<string, string>> = {
  tg16: "NEC - PC Engine - TurboGrafx-16",
  sg1000: "Sega - SG-1000 - SC-3000",
  "neo-geo-pocket": "SNK - NeoGeo Pocket",
  "neo-geo-pocket-color": "SNK - NeoGeo Pocket Color",
  lynx: "Atari - Atari Lynx",
  atari2600: "Atari - Atari 2600",
  atari7800: "Atari - Atari 7800",
};
const NO_INTRO_ITEM = "no-intro-rom-sets-2025";

/** Where base ROMs are read: the 2025 No-Intro sets, a ZIP a system and a 7z a game. */
export class BaseSource {
  private zips: string[] | null = null;
  private readonly directories = new Map<string, Promise<Map<string, KnownEntry[]>>>();

  private async zipNames(): Promise<string[]> {
    if (this.zips === null) {
      const body = (await (await fetch(`https://archive.org/metadata/${NO_INTRO_ITEM}`)).json()) as { files?: Array<{ name: string }> };
      this.zips = (body.files ?? []).map((file) => file.name).filter((name) => name.endsWith(".zip"));
    }
    return this.zips;
  }

  private remote(zip: string): Remote {
    return new Remote(`https://archive.org/download/${NO_INTRO_ITEM}/${encodeURIComponent(zip)}`, {});
  }

  /** A system ZIP's members by their name's stem (`Super Mario World (USA)`). */
  private async membersOf(zip: string): Promise<Map<string, KnownEntry[]>> {
    let found = this.directories.get(zip);
    if (found === undefined) {
      found = (async () => {
        const out = new Map<string, KnownEntry[]>();
        for (const entry of directoryEntries(await this.remote(zip).directory())) {
          const name = entryNames(entry)[0] ?? "";
          const stem = name.slice(name.lastIndexOf("/") + 1).replace(/\.(7z|zip)$/i, "");
          if (stem === "" || name.endsWith("/")) continue;
          out.set(stem, [...(out.get(stem) ?? []), { name, localOffset: entry.localOffset, compressedSize: entry.compressedSize, size: entry.size, crc32: "", method: entry.method }]);
        }
        return out;
      })();
      this.directories.set(zip, found);
    }
    return await found;
  }

  /**
   * The base's bytes, checked against its SHA-1. An NES file the sets do not hold as it is (a TOSEC or
   * GoodNES copy under an older iNES header) is found by its ROM: a No-Intro file of the same title
   * whose header, written as an iNES 1.0 one, makes the base's SHA-1. That No-Intro file is then the
   * base, when the catalogue lists it, so an install fetches a file the sets hold; else the base made.
   */
  async bytes(base: Base, bases: Bases): Promise<{ bytes: Uint8Array; base: Base }> {
    const prefix = NO_INTRO_2025[base.slug] ?? resolvePlatform(base.slug)?.libretroName ?? "";
    // The catalogue's NES files have their iNES header, which the headerless set's do not.
    const zips = (await this.zipNames()).filter((zip) => prefix !== "" && zip.startsWith(`${prefix} (`) && !zip.includes("(Headerless)"));
    if (zips.length === 0) throw new Error(`no No-Intro 2025 set for ${base.slug}`);
    const stem = base.rom.replace(/\.[^.]+$/, "");
    const ines = INES_PLATFORMS.includes(base.slug);
    // The catalogue's name first; then, since No-Intro renames (`Columns (Brazil)` is now `Columns
    // (USA, Europe, Brazil) (En)`), every member of the same bare title, each checked by its SHA-1.
    // TOSEC names a revision in the title (`Legend of Zelda Rev PRG0, The`), which No-Intro does not.
    const bare = (name: string): string =>
      name
        .replace(/\s*[([].*$/, "")
        .replace(/\s+Rev\s+(?:PRG\d|[A-Z0-9])\b/i, "")
        .toLowerCase();
    const tried = new Set<string>();
    for (const loose of [false, true]) {
      for (const zip of zips) {
        const members = await this.membersOf(zip);
        // The catalogue may name a file in TOSEC's style under a No-Intro title: both are tried.
        const entries = loose
          ? [...members].filter(([name]) => bare(name) === bare(stem) || bare(name) === bare(base.title)).flatMap(([, list]) => list)
          : [...(members.get(stem) ?? []), ...(members.get(base.title) ?? [])];
        for (const entry of entries.slice(0, 32)) {
          if (tried.has(`${zip}/${entry.name}`)) continue;
          tried.add(`${zip}/${entry.name}`);
          const archive = await this.remote(zip).member(entry);
          for (const file of archiveFiles(archive, entry.name)) {
            const sha1 = sha1Hex(file.bytes);
            if (sha1 === base.sha1) return { bytes: file.bytes, base };
            if (!ines || file.bytes.length !== base.size || !isInes(file.bytes)) continue;
            const body = file.bytes.subarray(INES_HEADER_BYTES);
            for (const header of inesHeaders(file.bytes.subarray(0, INES_HEADER_BYTES))) {
              const made = new Uint8Array(file.bytes.length);
              made.set(header);
              made.set(body, INES_HEADER_BYTES);
              if (sha1Hex(made) !== base.sha1) continue;
              const listed = bases.bySha1.get(sha1);
              return listed !== undefined && listed.slug === base.slug ? { bytes: file.bytes, base: listed } : { bytes: made, base };
            }
          }
        }
      }
    }
    throw new Error("base not in the No-Intro 2025 sets");
  }
}

/** Whether a file starts with an iNES header's magic. */
function isInes(bytes: Uint8Array): boolean {
  return bytes.length > INES_HEADER_BYTES && bytes[0] === 0x4e && bytes[1] === 0x45 && bytes[2] === 0x53 && bytes[3] === 0x1a;
}

// ---------------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------------

async function itemSha1s(): Promise<{ zip: string; sql: string }> {
  const body = (await (await fetch(`https://archive.org/metadata/${RHDN_ITEM}`)).json()) as { files?: Array<{ name: string; sha1?: string }> };
  const sha1Of = (name: string): string => body.files?.find((file) => file.name === name)?.sha1 ?? "";
  return { zip: sha1Of(RHDN_ZIP), sql: sha1Of(RHDN_SQL_ZIP) };
}

/** Run `work` over `items` on `width` workers at once. */
async function pool<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < items.length) await work(items[next++]!);
    }),
  );
}

async function main(): Promise<void> {
  const [dir, catalogueDir, minutesText] = process.argv.slice(2);
  if (dir === undefined || catalogueDir === undefined || minutesText === undefined) {
    console.error("usage: IA_ACCESS=… IA_SECRET=… node scripts/romhacking-scan.ts <scan-dir> <catalogue-dir> <minutes>");
    process.exit(2);
  }
  if (!process.env.IA_ACCESS || !process.env.IA_SECRET) {
    console.log("Romhacking.net: skipped, IA_ACCESS and IA_SECRET are not set");
    return;
  }
  const auth = { Authorization: `LOW ${process.env.IA_ACCESS}:${process.env.IA_SECRET}` };
  mkdirSync(dir, { recursive: true });
  const deadline = Date.now() + Number(minutesText) * 60_000;
  const scan = readRhdnScan(dir);
  const only = new Set((process.env.RHDN_ONLY ?? "").split(",").filter((slug) => slug !== ""));

  // The item: read again only when archive.org's SHA-1 of either file moved.
  const sha1s = await itemSha1s();
  if (sha1s.zip === "" || sha1s.sql === "") throw new Error(`archive.org did not list ${RHDN_ZIP} and ${RHDN_SQL_ZIP} with their SHA-1`);
  const big = new Remote(rhdnUrl(RHDN_ZIP), auth);
  // Read again, too, when the candidates were kept before they carried their game and match.
  if (sha1s.zip !== scan.zipSha1 || sha1s.sql !== scan.sqlSha1 || scan.candidates.some((candidate) => candidate.game === undefined)) {
    const sqlZip = await new Remote(rhdnUrl(RHDN_SQL_ZIP), auth).whole();
    const index = zipDirectory(sqlZip).findIndex((record) => record.name.endsWith(".sql"));
    if (index < 0) throw new Error(`${RHDN_SQL_ZIP} holds no .sql`);
    const sql = new TextDecoder().decode(zipMemberBytes(sqlZip, index));
    const entries = patchEntries(await big.directory());
    scan.candidates = candidatesOf(sql, entries);
    if (sha1s.zip !== scan.zipSha1) scan.results = {};
    scan.zipSha1 = sha1s.zip;
    scan.sqlSha1 = sha1s.sql;
    writeRhdnScan(dir, scan);
    console.log(`Romhacking.net: ${scan.candidates.length} rows with a patch and a base checksum, ${entries.size} patch archives in the ZIP`);
  }

  // A row not made by older rules is tried again by these.
  if (scan.rules !== RHDN_SCAN_RULES) {
    // An archive of variants is chosen again too: its results are kept under `<row>#<member>`, by the rules that chose them.
    for (const [key, result] of Object.entries(scan.results)) if ("error" in result || key.includes("#")) delete scan.results[key];
    scan.rules = RHDN_SCAN_RULES;
  }

  // The bases the catalogue lists.
  const platforms: Array<[string, Awaited<ReturnType<typeof catalogueGames>> & object]> = [];
  for (const slug of RHDN_PLATFORMS) {
    if (only.size > 0 && !only.has(slug)) continue;
    const games = await catalogueGames(catalogueDir, slug);
    if (games !== null) platforms.push([slug, games]);
  }
  // NES rows often name the ROM without its iNES header: No-Intro's DAT lists those checksums beside the headered ones.
  const headerless = new Map<string, Headerless[]>();
  const nesDat = PINNED_PLATFORMS.find((platform) => platform.slug === "nes")?.also?.find((also) => also.format === "dat")?.url;
  if (nesDat !== undefined && platforms.some(([slug]) => slug === "nes")) {
    const response = await fetch(nesDat);
    if (!response.ok) throw new Error(`${nesDat}: HTTP ${response.status}`);
    headerless.set("nes", headerlessOf(await response.text()));
  }
  const bases = basesOf(platforms, headerless);

  // Each row's tie, and the work left: rows grouped by base, so each base is read once.
  const variantRows = new Set(Object.keys(scan.results).filter((key) => key.includes("#")).map((key) => key.slice(0, key.indexOf("#"))));
  const skipped = new Map<string, number>();
  const skip = (reason: string): void => void skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
  const work = new Map<string, { base: Base; rows: Array<{ candidate: RhdnCandidate; forms: RhdnForm[]; key: string }> }>();
  let tied = 0;
  const untied: RhdnCandidate[] = [];
  for (const candidate of scan.candidates) {
    if (candidate.entry === null) {
      skip("its patch is not in the ZIP");
      continue;
    }
    const tie = tieBase(candidate.info, bases);
    if (tie === null) {
      untied.push(candidate);
      continue;
    }
    tied += 1;
    const forms = formsFor(candidate.hint, tie.base, tie.matched, candidate.info);
    if (typeof forms === "string") {
      skip(forms);
      continue;
    }
    const key = `${candidate.id}:${tie.base.sha1}`;
    const held = scan.results[key];
    if ((held !== undefined && !("error" in held && held.retry === true)) || variantRows.has(key)) continue;
    const group = work.get(tie.base.sha1) ?? { base: tie.base, rows: [] };
    group.rows.push({ candidate, forms, key });
    work.set(tie.base.sha1, group);
  }
  const left = [...work.values()].sort((a, b) => a.base.slug.localeCompare(b.base.slug) || a.base.sha1.localeCompare(b.base.sha1));
  console.log(`Romhacking.net: ${tied} rows tied to a catalogue base; ${left.reduce((sum, group) => sum + group.rows.length, 0)} to make, on ${left.length} bases`);

  const source = new BaseSource();
  let made = 0;
  let sinceWrite = 0;
  // One row made on a base's bytes (`held`, the file of the catalogue they are), its results kept by `key`.
  const makeRow = async (candidate: RhdnCandidate, forms: readonly RhdnForm[], key: string, base: Uint8Array, held: Base): Promise<void> => {
    try {
      const archive = await big.member(candidate.entry!);
      const results = makeFrom(archiveFiles(archive, candidate.entry!.name), base, forms, held.title).filter((result) => sha1Hex(result.bytes) !== held.sha1);
      if (results.length === 0) throw new Error("it changes nothing");
      if (results.every((result) => result.bytes.length > RHDN_MAX_BYTES)) throw new Error(`its result is over ${RHDN_MAX_BYTES / 1024 / 1024} MiB`);
      for (const result of results) {
        if (result.bytes.length > RHDN_MAX_BYTES) continue;
        // An archive of variants lists each as a game of its own, named by its patch's file.
        const variant = results.length > 1;
        scan.results[variant ? `${key}#${result.member}` : key] = {
          id: candidate.id,
          kind: candidate.kind,
          slug: held.slug,
          title: rhdnTitle({ id: candidate.id, kind: candidate.kind, row: candidate, member: result.member, variant }, held.title),
          entry: candidate.entry!,
          member: result.member,
          format: result.format,
          header: result.form.header,
          swap: result.form.swap,
          ...(result.form.layout === undefined ? {} : { layout: result.form.layout }),
          base: { sha1: held.sha1, crc32: held.crc32, size: held.size },
          target: { sha1: sha1Hex(result.bytes), crc32: crc32(result.bytes), md5: digest("md5", result.bytes), size: result.bytes.length },
        };
        made += 1;
      }
      if (results.length > 1) delete scan.results[key];
    } catch (caught) {
      const error = caught instanceof Error ? caught.message : String(caught);
      scan.results[key] = { error, retry: /HTTP|fetch failed|timeout|aborted|ECONN/i.test(error) };
    }
    sinceWrite += 1;
    if (sinceWrite >= 200) {
      sinceWrite = 0;
      writeRhdnScan(dir, scan);
    }
  };
  await pool(left, 6, async (group) => {
    if (Date.now() > deadline) return;
    let base: Uint8Array;
    // The base patched: the tied one, or the No-Intro file of the same ROM an NES copy was found by.
    let held: Base;
    try {
      ({ bytes: base, base: held } = await source.bytes(group.base, bases));
    } catch (caught) {
      const error = caught instanceof Error ? caught.message : String(caught);
      for (const row of group.rows) scan.results[row.key] = { error: `base: ${error}`, retry: !/not in the No-Intro|no No-Intro/.test(error) };
      return;
    }
    for (const { candidate, forms, key } of group.rows) await makeRow(candidate, forms, key, base, held);
  });
  writeRhdnScan(dir, scan);

  // **Hacks of hacks**: a row whose base is another row's verified result is made on that result,
  // remade from its own base and patch and checked against its SHA-1 first.
  const results = Object.values(scan.results).filter((result): result is RhdnScanResult => !("error" in result));
  const byTarget = new Map<string, RhdnScanResult>();
  for (const result of results) {
    byTarget.set(result.target.sha1, result);
    if (!byTarget.has(result.target.crc32)) byTarget.set(result.target.crc32, result);
  }
  const hasResult = new Set(Object.keys(scan.results).map((key) => key.split(":").slice(0, 2).join(":")));
  const remade = new Map<string, Promise<Uint8Array>>();
  const remake = (result: RhdnScanResult): Promise<Uint8Array> => {
    let found = remade.get(result.target.sha1);
    if (found === undefined) {
      found = (async () => {
        const base = bases.bySha1.get(result.base.sha1) ?? null;
        const bytes = base === null ? await remake(byTarget.get(result.base.sha1)!) : (await source.bytes(base, bases)).bytes;
        const files = archiveFiles(await big.member(result.entry), result.entry.name);
        const patch = files.find((file) => file.name === result.member);
        if (patch === undefined) throw new Error(`its base's archive holds no ${result.member}`);
        const out = fromPatchForm(applyPatch(toPatchForm(bytes, result), patch.bytes), result, bytes);
        if (sha1Hex(out) !== result.target.sha1) throw new Error("its base, remade, is not its scan's");
        return out;
      })();
      remade.set(result.target.sha1, found);
    }
    return found;
  };
  const chained: Array<{ candidate: RhdnCandidate; result: RhdnScanResult }> = [];
  const byTitle: RhdnCandidate[] = [];
  for (const candidate of untied) {
    const checksums = [candidate.info.fileSha1, candidate.info.romSha1, ...candidate.info.otherSha1, ...candidate.info.crc32].filter((one): one is string => one !== null);
    const result = checksums.map((checksum) => byTarget.get(checksum)).find((one) => one !== undefined);
    if (result !== undefined) chained.push({ candidate, result });
    else byTitle.push(candidate);
  }
  let chainMade = 0;
  await pool(chained, 6, async ({ candidate, result }) => {
    const held: Base = { slug: result.slug, title: result.title, rom: result.title, sha1: result.target.sha1, crc32: result.target.crc32, size: result.target.size };
    const key = `${candidate.id}:${held.sha1}`;
    if (hasResult.has(candidate.id) || Date.now() > deadline) return;
    const forms = formsFor(candidate.hint, held, "file", candidate.info);
    if (typeof forms === "string") {
      scan.results[key] = { error: forms };
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = await remake(result);
    } catch (caught) {
      scan.results[key] = { error: `base: ${caught instanceof Error ? caught.message : String(caught)}` };
      return;
    }
    const before = made;
    await makeRow(candidate, forms, key, bytes, held);
    chainMade += made - before;
  });

  // **Another dump of a game the catalogue holds**: a row whose checksum is no catalogue file's, tied by
  // its game's title (or its No-Intro match) to the files of that title on its platform, each read and
  // put in every form an older dump took (a copier header before an SNES or PC Engine file, N64's
  // byte-swapped order, an NES file's iNES 1.0 header); a form whose checksum is the row's is its base.
  const titleWork = new Map<string, { base: Base; rows: RhdnCandidate[] }>();
  let noTitle = 0;
  for (const candidate of byTitle) {
    if (hasResult.has(candidate.id)) continue;
    const found = basesByTitle(candidate, platforms, bases);
    if (found.length === 0) {
      noTitle += 1;
      continue;
    }
    for (const base of found) {
      const group = titleWork.get(base.sha1) ?? { base, rows: [] };
      group.rows.push(candidate);
      titleWork.set(base.sha1, group);
    }
  }
  const tiedByTitle = new Set<string>();
  let titleMade = 0;
  await pool([...titleWork.values()], 6, async (group) => {
    if (Date.now() > deadline) return;
    let bytes: Uint8Array;
    try {
      bytes = (await source.bytes(group.base, bases)).bytes;
    } catch {
      return;
    }
    const forms = olderForms(group.base.slug, bytes);
    for (const candidate of group.rows) {
      if (tiedByTitle.has(candidate.id)) continue;
      const checksums = new Set([candidate.info.fileSha1, candidate.info.romSha1, ...candidate.info.otherSha1, ...candidate.info.crc32].filter((one): one is string => one !== null));
      const form = forms.find((one) => checksums.has(one.sha1) || checksums.has(one.crc32));
      if (form === undefined) continue;
      tiedByTitle.add(candidate.id);
      const key = `${candidate.id}:${group.base.sha1}`;
      if (typeof form.form === "string") {
        scan.results[key] = { error: form.form };
        continue;
      }
      const before = made;
      await makeRow(candidate, [form.form], key, bytes, group.base);
      titleMade += made - before;
    }
  });
  for (const candidate of byTitle) {
    if (hasResult.has(candidate.id) || tiedByTitle.has(candidate.id)) continue;
    if (basesByTitle(candidate, platforms, bases).length > 0) scan.results[`${candidate.id}:title`] = { error: "no file of its title is its base, in any form an older dump took" };
  }
  writeRhdnScan(dir, scan);
  console.log(`Romhacking.net: ${chained.length} hacks of a verified result (${chainMade} made); ${byTitle.length} rows of no catalogue file, ${noTitle} with no file of their title, ${tiedByTitle.size} tied by title (${titleMade} made)`);
  skipped.set("its base is no file of the catalogue, nor of its title on its platform", noTitle);

  // The census: rows, results by platform, and failures by reason.
  const verified = rhdnPatchesFromScan(scan);
  const failures = new Map<string, number>();
  for (const result of Object.values(scan.results)) {
    if (!("error" in result)) continue;
    const reason = result.error.replace(/\d[\d,]*/g, "N").slice(0, 80);
    failures.set(reason, (failures.get(reason) ?? 0) + 1);
  }
  const tried = new Set(Object.keys(scan.results).map((key) => key.split("#")[0]!));
  const pending = left.reduce((sum, group) => sum + group.rows.filter((row) => !tried.has(row.key)).length, 0);
  console.log(`Romhacking.net: ${scan.candidates.length} rows, ${tied} tied, ${made} made this run, ${pending} left`);
  console.log(`  verified: ${Object.entries(verified).map(([slug, list]) => `${slug} ${list.length} (${list.filter((one) => one.kind === "hack").length} hacks)`).join(", ")}`);
  console.log(`  left out before patching: ${[...skipped].sort((a, b) => b[1] - a[1]).map(([reason, count]) => `${reason} ${count}`).join("; ")}`);
  console.log(`  failed: ${[...failures].sort((a, b) => b[1] - a[1]).map(([reason, count]) => `${reason} ${count}`).join("; ")}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
