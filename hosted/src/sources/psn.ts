// PlayStation 3's PSN games, from No-Intro's package records and NoPayStation's catalogue (ADR-0090).
//
// The PlayStation 3 dump carries No-Intro's PSN records beside Redump's discs: 46,136 packages, most of
// them add-ons, avatars and themes, with nothing in a record to tell a game from an add-on. NoPayStation's
// games catalogue does: a package whose No-Intro name is the last part of a games-catalogue link is a
// game, and one Sony still serves. Measured 2026-12-15: 2,594 games, 4,366 packages, every one the same
// size as its record.
//
// A game is its package and, when it is paid for, its licence (`<content id>.rap`): 16 bytes whose hex
// the catalogue gives. The licence's checksums are worked out from those bytes, so the file the plugin
// writes at play time is the file the catalogue lists. A paid game whose key the catalogue lacks is
// left out: it would install and not start.
//
// **A free trial and its unlock.** Many PSN games were one free package, the trial, and a small paid
// "Full Game Unlock" that turns it into the full game. The games catalogue lists the trial as the game
// (licence `NOT REQUIRED`); the add-ons catalogue lists the unlock: a few-KB package and its key. A
// trial whose unlock both catalogues can serve is listed as the full game: the trial's package, the
// unlock's package and the unlock's licence. Measured 2026-12-17: 129 of the 661 free games, every
// unlock package in No-Intro's records. Other free games stay as they are; the catalogue cannot tell
// a free game from a trial with no unlock recorded.

import type { RomSignature } from "./hasheous.ts";
import type { DatRecord } from "./dat.ts";
import { crc32 } from "./crc32.ts";
import { sha1Hex } from "./sha1.ts";
import { base64Decode, utf8Decode } from "./bytes.ts";
import { baseOf } from "./names.ts";

/** The catalogue's regions as a No-Intro name writes them. */
const REGIONS: Record<string, string> = { US: "USA", EU: "Europe", JP: "Japan", ASIA: "Asia", KR: "Korea", HK: "Hong Kong", INT: "World" };

/**
 * The game's title: the catalogue's name for the package, never Hasheous's game.
 *
 * Hasheous groups a package under whatever game it matched, which for PSN records is often another
 * one: measured 2026-12-15, Armored Core's PS one Classic package sat in a game named after an
 * Oreshika avatar. The catalogue names the package itself.
 */
function titleOf(row: CatalogueRow): string {
  return row.name.replace(/\s*:\s*/g, " - ").replace(/[\u2122\u00ae]/g, "").replace(/\s+/g, " ").trim();
}

/** An add-on that turns a trial into the full game: `Full Game Unlock`, `Unlock Key`, `Full Version`… */
const UNLOCK = /full game unlock|unlock key|full game|full version|trial to full|upgrade to full/i;

/** The PSN games one dump's signatures hold that the catalogue serves, as records of one platform. */
export function psnGames(
  signatures: readonly RomSignature[],
  rows: readonly CatalogueRow[],
  addOns: readonly CatalogueRow[] = [],
): DatRecord[] {
  const byPackage = new Map<string, CatalogueRow>();
  for (const row of rows) if (!byPackage.has(row.packageName)) byPackage.set(row.packageName, row);
  const packages = new Map<string, RomSignature>();
  for (const record of signatures) {
    if (record.source === "NoIntros" && record.sha1 !== "" && /\.pkg$/i.test(record.romName) && !packages.has(record.romName)) {
      packages.set(record.romName, record);
    }
  }
  const unlocks = new Map<string, CatalogueRow>();
  for (const row of addOns) {
    if (row.rap === null || !UNLOCK.test(row.name) || !packages.has(row.packageName)) continue;
    const kept = unlocks.get(row.titleId);
    if (kept === undefined || row.name.length < kept.name.length) unlocks.set(row.titleId, row);
  }

  const out: DatRecord[] = [];
  const seen = new Set<string>();
  const names = new Set<string>();
  for (const record of signatures) {
    if (record.source !== "NoIntros" || record.sha1 === "" || !/\.pkg$/i.test(record.romName)) continue;
    const row = byPackage.get(record.romName);
    if (row === undefined || seen.has(record.sha1)) continue;
    if (row.rapRequired && row.rap === null) continue;
    seen.add(record.sha1);

    const region = REGIONS[row.region.toUpperCase()] ?? "";
    const base = `${titleOf(row)}${region === "" ? "" : ` (${region})`} (PSN)`;
    const gameName = names.has(base.toLowerCase()) ? `${base} [${row.titleId}]` : base;
    names.add(gameName.toLowerCase());

    out.push({
      gameName,
      romName: record.romName,
      size: record.size >= 0 ? record.size : row.size,
      crc32: record.crc32,
      md5: record.md5,
      sha1: record.sha1,
      status: "",
      acceptable: true,
      authority: "nointro",
    });
    if (row.rap !== null) {
      out.push(licenceRecord(gameName, row.contentId, row.rap));
      continue;
    }
    const unlock = unlocks.get(row.titleId);
    const unlockPackage = unlock === undefined ? undefined : packages.get(unlock.packageName);
    if (unlock === undefined || unlockPackage === undefined || seen.has(unlockPackage.sha1)) continue;
    seen.add(unlockPackage.sha1);
    out.push({
      gameName,
      romName: unlockPackage.romName,
      size: unlockPackage.size >= 0 ? unlockPackage.size : (unlock.size ?? -1),
      crc32: unlockPackage.crc32,
      md5: unlockPackage.md5,
      sha1: unlockPackage.sha1,
      status: "",
      acceptable: true,
      authority: "nointro",
    });
    out.push(licenceRecord(gameName, unlock.contentId, unlock.rap!));
  }
  return out;
}

/** A licence's record: its checksums are worked out from the key, so they are the file written at play time. */
function licenceRecord(gameName: string, contentId: string, rap: string): DatRecord {
  const bytes = rapBytes(rap);
  return {
    gameName,
    romName: `${contentId.toUpperCase()}.rap`,
    size: bytes.length,
    crc32: crc32(bytes),
    md5: "",
    sha1: sha1Hex(bytes),
    status: "",
    acceptable: true,
    authority: "nointro",
  };
}

// ---- NoPayStation's catalogue ----

/** Where the catalogues are published. A catalogue URL, not a content mirror. */
export const CATALOGUE_URL = "https://nopaystation.com/tsv/{name}.tsv";

/** PlayStation 3's games catalogue. */
export const PS3_CATALOGUE = "PS3_GAMES";

/** PlayStation 3's add-ons catalogue, read for the unlocks that turn a trial into the full game. */
export const PS3_ADD_ONS = "PS3_DLCS";

/** The platform whose catalogue lists PSN games. */
export const PSN_PLATFORM = "ps3";

/** The games catalogue is 1.8 MB (2026-12-15), the add-ons 2.8 MB (2026-12-17). */
export const MAX_CATALOGUE_BYTES = 32 << 20;

/** A catalogue older than this is re-read. They change rarely. */
export const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;

/** Column names, matched case-insensitively because the header is the source's. */
const COLUMNS = {
  id: "title id",
  region: "region",
  name: "name",
  pkg: "pkg direct link",
  rap: "rap",
  contentId: "content id",
  size: "file size",
  sha256: "sha256",
} as const;

const SIZE_UNITS: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

/**
 * The package size in bytes, or null when the column cannot be read.
 *
 * Two spellings are in the catalogues: a raw byte count (`987927856`, most rows) and a decimal
 * gigabyte count (`4.7`). A number with a decimal point, or with a K/M/G suffix, is a quantity; a bare
 * integer of four or more digits is bytes; a bare `4` is unknown rather than four bytes.
 */
export function parseSize(value: string): number | null {
  const text = (value ?? "").trim();
  if (text === "") return null;
  const upper = text.toUpperCase();
  for (const [suffix, multiplier] of Object.entries(SIZE_UNITS)) {
    if (upper.endsWith(suffix)) {
      const amount = Number.parseFloat(upper.slice(0, -1));
      return Number.isFinite(amount) ? Math.trunc(amount * multiplier) : null;
    }
  }
  if (text.includes(".")) {
    const amount = Number.parseFloat(text);
    return Number.isFinite(amount) ? Math.trunc(amount * SIZE_UNITS.G!) : null;
  }
  const number = Number.parseInt(text, 10);
  if (!Number.isFinite(number)) return null;
  return number >= 1024 ? number : null;
}

/** What the catalogue writes for a game that needs no licence (measured 2026-12-16: 659, 4 and 1 rows). */
const NO_LICENCE: ReadonlySet<string> = new Set(["NOT REQUIRED", "NOT NEEDED", "N/A"]);

/** One row of a catalogue that has a package. */
export interface CatalogueRow {
  titleId: string;
  name: string;
  url: string;
  /** The last part of the link, which is No-Intro's name for the package. */
  packageName: string;
  size: number | null;
  sha256: string;
  /** `US`, `EU`, `JP`, `ASIA`… as the catalogue writes it. */
  region: string;
  contentId: string;
  /** The licence key, 32 hex digits, or null when the row gives none. */
  rap: string | null;
  /** False when the catalogue says the game needs no licence (`NOT REQUIRED`, `NOT NEEDED`, `N/A`). */
  rapRequired: boolean;
}

/** The last part of a package link, without a query: `…/NPUB30024_00/<name>.pkg` → `<name>.pkg`. */
export function packageName(url: string): string {
  const path = url.split(/[?#]/)[0] ?? "";
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Split a TSV body into the rows that have a package, keyed by lower-cased header. */
export function parseCatalogue(body: string): CatalogueRow[] {
  const text = body.replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) throw new Error("catalogue had no header row");

  const header = (lines[0] ?? "").split("\t").map((cell) => cell.trim().toLowerCase());
  const columnIndex = new Map<string, number>();
  header.forEach((cell, index) => {
    if (cell !== "" && !columnIndex.has(cell)) columnIndex.set(cell, index);
  });

  // **A page in the catalogue's place is not an empty catalogue**: read as one, a challenge page
  // answered as 200 left PlayStation 3 without its PSN games until the next read.
  if (!columnIndex.has(COLUMNS.pkg)) throw new Error("not a catalogue: its first line names no package link");

  const rows: CatalogueRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split("\t");
    const cell = (key: string): string => {
      const index = columnIndex.get(key);
      return index === undefined ? "" : (cells[index] ?? "").trim();
    };
    const url = cell(COLUMNS.pkg);
    // `MISSING` (or an empty cell) is a title the catalogue knows and cannot supply.
    if (!/^https?:\/\//i.test(url)) continue;
    const name = cell(COLUMNS.name);
    const titleId = cell(COLUMNS.id);
    if (name === "" || titleId === "") continue;
    const rap = cell(COLUMNS.rap);
    rows.push({
      titleId,
      name,
      url,
      packageName: packageName(url),
      size: parseSize(cell(COLUMNS.size)),
      sha256: cell(COLUMNS.sha256).toLowerCase(),
      region: cell(COLUMNS.region),
      contentId: cell(COLUMNS.contentId),
      rap: /^[0-9a-f]{32}$/i.test(rap) ? rap.toUpperCase() : null,
      rapRequired: !NO_LICENCE.has(rap.toUpperCase()),
    });
  }
  return rows;
}

/** A licence's 16 bytes from its 32 hex digits. */
export function rapBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

/** A licence file's content id: `EP0002-NPEB00113_00-CALLOFDUTYCLSCFR.rap` → its name without `.rap`. */
export function licenceContentId(rom: string): string | null {
  const base = baseOf(rom);
  return /\.rap$/i.test(base) ? base.slice(0, -4).toUpperCase() : null;
}

/** Read a catalogue body from a fetch answer, refusing one too large to hold. */
export function catalogueBody(response: { status: number; body: string; bodyBase64?: string }, url: string): string {
  if (response.status >= 400) throw new Error(`${url} answered ${response.status}`);
  const body = response.bodyBase64 !== undefined ? utf8Decode(base64Decode(response.bodyBase64)) : response.body;
  if (body.length > MAX_CATALOGUE_BYTES) throw new Error(`${url} is larger than ${MAX_CATALOGUE_BYTES} bytes; refusing to buffer it`);
  return body;
}
