// An archive.org item's files as a catalogue (the `files` source format, ADR-0096).
//
// The Total DOS Collection is one archive.org item of game ZIPs, and no DAT lists them: libretro's DOS
// DAT lists the executables inside the games, and Hasheous's DOS dump holds 3 of the item's 8,598
// SHA-1s. archive.org's own file list (`<item>_files.xml`) does: every file's path, size, CRC-32, MD5
// and SHA-1. Each ZIP under the pinned folder is a game whose one file is that ZIP, so the copy a play
// serves is the item's file itself, proved by the SHA-1 archive.org published (ADR-0032).
//
// **Names.** The collection names a file TOSEC's way with two additions:
//
//   `Ghosthunter [a1] (De) (1988)(Roman Pfneudl) [Action].zip`
//   `Money Bags- Beat the Gnome of Zurich [DC] (1988)(Cosmi Corporation) [Simulation].img.zip`
//
// a genre list in brackets last, and, for a game kept as a disk copy (`[DC]`), the image's form before
// `.zip`. The game is named without either; the file keeps its own name, which is what a client saves.
// Language tags (`(De)`), TOSEC's dump flags (`[a1]`, `[h1]`, `[b1]`, `[tr Ru]`), the version and
// `(Installer)` stay in the name, where the release kinds and 1G1R read them as they do any TOSEC name.

import type { DatRecord } from "./dat.ts";
import { XmlScanner, toChunks, type TextChunks } from "./reader.ts";

/** A disk image's form between a game's name and `.zip` (`X.img.zip`): DOSBox Pure mounts it from the ZIP. */
const IMAGE_FORM = /\.(?:img|ima|jrc|vhd)$/i;

/** The bracket a name ends with: in the collection, its genre list (`[Action]`, `[Adventure, Role-Playing (RPG)]`). */
const LAST_BRACKET = /\s*\[([^\]]*)\]$/;

/**
 * A TOSEC flag or one of the collection's own (`[SW]` shareware, `[FW]` freeware, `[SWR]` registered,
 * `[DC]` disk copy): never a genre, so a name that ends in one keeps it.
 */
const FLAG = /^(?:!|[abfhopt][0-9]*|cr[0-9]*|tr\b.*|T[+-].*|SWR?|FW|DC)$/;

/** A game's name from its file's: no `.zip`, no image form, no genre list. */
export function itemGameName(fileName: string): string {
  const stem = fileName.replace(/\.zip$/i, "").replace(IMAGE_FORM, "");
  const last = LAST_BRACKET.exec(stem);
  if (last === null || FLAG.test((last[1] ?? "").trim())) return stem.trim();
  return stem.slice(0, last.index).trim() || stem.trim();
}

/**
 * One file of the list as a game's record, or null when it is not a game: outside `prefix`, or not a
 * ZIP. The record is named as `itemGameName` names its game, and its file is the ZIP's own name.
 */
export function itemFileRecord(record: DatRecord, prefix: string): DatRecord | null {
  const path = record.romName;
  if (!path.startsWith(prefix) || !/\.zip$/i.test(path)) return null;
  const fileName = path.slice(path.lastIndexOf("/") + 1);
  if (fileName === "") return null;
  return { ...record, gameName: itemGameName(fileName), romName: fileName };
}

/**
 * The name a collection game is looked up by in another database: its title before the first tag, with
 * no version after it. `Commander Keen 1 v1.31 (Installer) (1990)(Apogee Software)` → `Commander Keen 1`.
 * A title-only key, so a caller must also agree on the year ({@link collectionYear}) before it trusts one.
 */
export function collectionTitle(title: string): string {
  const cut = title.search(/\s*[([]/);
  const head = cut > 0 ? title.slice(0, cut) : title;
  return head.replace(/\s+v[0-9][0-9.]*[a-z0-9]*$/i, "").trim();
}

/** The year a collection game's name gives (`(1988)`), or null for none or a decade (`(199x)`). */
export function collectionYear(title: string): number | null {
  const match = /\((1[89][0-9]{2}|20[0-9]{2})\)/.exec(title);
  return match === null ? null : Number(match[1]);
}

// ---------------------------------------------------------------------------------------------
// An item of sets named by a DAT (arcade, ADR-0099).
//
// FinalBurn Neo's full non-merged set is an archive.org item of `<short name>.zip` files, each a game
// whole, its parent's and BIOS's chips inside. archive.org's file list gives each ZIP's SHA-1; the
// emulator's own DAT (`titles`) gives the set's title (`<description>`), its parent (`cloneof`) and
// whether it is a BIOS (`isbios`). Its records carry the chips' CRC-32s and sizes, no SHA-1, so it is
// read for names alone.
// ---------------------------------------------------------------------------------------------

/** What a DAT says of one set. */
export interface SetTitle {
  /** Its `<description>`, the name a player reads. */
  title: string;
  /** Its parent's short name, or "" for a parent. */
  cloneOf: string;
  /** The set whose chips it also loads (`romof`): its parent, or a BIOS set; "" for none. */
  romOf: string;
  /** A BIOS set, which is firmware and never a game. */
  bios: boolean;
}

/** Each `<game>` (or `<machine>`) of a Logiqx DAT, by its short name. */
export async function readSetTitles(text: TextChunks): Promise<Map<string, SetTitle>> {
  const titles = new Map<string, SetTitle>();
  let current: { name: string; cloneOf: string; romOf: string; bios: boolean } | null = null;
  let capturing = false;
  let description = "";
  const scanner = new XmlScanner((event) => {
    if (event.kind === "text") {
      if (capturing) description += event.text;
    } else if (event.kind === "start" && (event.name === "game" || event.name === "machine")) {
      current = { name: (event.attrs.name ?? "").trim(), cloneOf: (event.attrs.cloneof ?? "").trim(), romOf: (event.attrs.romof ?? "").trim(), bios: (event.attrs.isbios ?? "").trim() === "yes" };
      description = "";
    } else if (event.kind === "start" && event.name === "description" && current !== null && !event.selfClosing) {
      capturing = true;
    } else if (event.kind === "end" && event.name === "description") {
      capturing = false;
    } else if (event.kind === "end" && (event.name === "game" || event.name === "machine") && current !== null) {
      const set: { name: string; cloneOf: string; romOf: string; bios: boolean } = current;
      if (set.name !== "") titles.set(set.name, { title: description.trim() || set.name, cloneOf: set.cloneOf, romOf: set.romOf, bios: set.bios });
      current = null;
    }
  });
  for await (const chunk of toChunks(text)) scanner.push(chunk);
  scanner.finish();
  return titles;
}

/**
 * One file of the list as a set's game, or null when it is not one: outside `prefix`, not a ZIP, a set
 * the DAT does not name, or a BIOS set. The game takes the DAT's title and parent; its file and its set
 * name are the ZIP's own (`ddtod.zip`, `ddtod`), which is what a client saves and FinalBurn Neo looks up.
 *
 * **Another good copy, for a game that uses a BIOS** (`alternates`: short name → SHA-1 of another set's
 * `<short name>.zip`). A full non-merged ZIP packs its BIOS's chips, and another full set packs another
 * selection of them: measured 2026-12-19, MAME's public full set (`arcade_arquivista.exe`) holds every
 * chip FinalBurn Neo names for `mslug`, `bstars` and `kof98`'s own, and 33 of the 37 `neogeo` BIOS chips
 * (not the optional `neo-po`, `neo-epo`, `neodebug`, `neopen`). Its ZIP is then the game's `altSha1`, so
 * a play may serve it, a direct download where the set's own item asks for an account. A game with no
 * BIOS takes none: two ZIPs of it that differ are two dumps.
 */
export function itemSetRecord(
  record: DatRecord,
  prefix: string,
  titles: ReadonlyMap<string, SetTitle>,
  alternates: ReadonlyMap<string, string> = new Map(),
): DatRecord | null {
  const path = record.romName;
  if (!path.startsWith(prefix) || !/\.zip$/i.test(path)) return null;
  const fileName = path.slice(prefix.length);
  if (fileName === "" || fileName.includes("/")) return null;
  const setName = fileName.replace(/\.zip$/i, "");
  const set = titles.get(setName);
  if (set === undefined || set.bios) return null;
  const other = alternates.get(setName);
  const alternate = other !== undefined && other !== record.sha1 && usesBios(set, titles) ? other : null;
  return {
    ...record,
    gameName: set.title,
    romName: fileName,
    setName,
    ...(set.cloneOf === "" ? {} : { cloneOf: set.cloneOf }),
    ...(alternate === null ? {} : { altSha1: [alternate] }),
  };
}

/** Whether a set loads a BIOS set's chips, itself or through its parent (`romof`). */
function usesBios(set: SetTitle, titles: ReadonlyMap<string, SetTitle>): boolean {
  let at: SetTitle | undefined = set;
  for (let depth = 0; at !== undefined && at.romOf !== "" && depth < 4; depth += 1) {
    at = titles.get(at.romOf);
    if (at?.bios === true) return true;
  }
  return false;
}

/**
 * Another item's `<short name>.zip` files under `prefix`, by short name and SHA-1, from its file list's
 * records: the alternates {@link itemSetRecord} reads.
 */
export function alternateZips(records: Iterable<DatRecord>, prefix: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const record of records) {
    const path = record.romName;
    if (!path.startsWith(prefix) || !/\.zip$/i.test(path) || record.sha1 === "") continue;
    const fileName = path.slice(prefix.length);
    if (fileName === "" || fileName.includes("/")) continue;
    out.set(fileName.replace(/\.zip$/i, ""), record.sha1);
  }
  return out;
}
